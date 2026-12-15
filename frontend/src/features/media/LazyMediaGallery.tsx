import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { onDemand } from "@/shared/ui/onDemand";
import { groupWidth, isVisual, layoutFor, singleBox } from "./galleryLayout";
import type { MediaGallery as Eager } from "./MediaGallery";

// The gallery's code (tiles, the viewer's hookup, audio players) loads with the first post that has pictures, not with
// every Community visit (its size budget, 260 KB)
const Gallery = onDemand(() => import("./MediaGallery").then((m) => m.MediaGallery));

type Props = ComponentProps<typeof Eager>;

/**
 * MediaGallery, on demand. Until its code is here (the first time in a visit), boxes of exactly its size hold the place
 * (the same layout rules and the pictures' own sizes), so nothing moves when it arrives; the pictures load into it as
 * they always do. P-CH-1: a screen reader hears "2 pictures, loading"; and if the code can't load, the boxes stay with
 * "Couldn't load the pictures." (or "You're offline.") and Try again inside, which loads it afresh, so a pictures-only
 * post never becomes an empty card.
 */
export function MediaGallery(props: Props) {
  const count = props.media.filter(isVisual).length;
  const what = count === 1 ? "1 picture" : `${count} pictures`;
  return (
    <Gallery {...props}
             loading={<GalleryBoxes {...props}><span className="sr-only">{what}, loading</span></GalleryBoxes>}
             // a failed chunk is always a TypeError, so only the browser can say it's offline
             failed={(retry) => (
               <GalleryBoxes {...props}>
                 <div role="status" className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-3 text-center text-sm">
                   <span>{typeof navigator !== "undefined" && navigator.onLine === false ? "You're offline." : "Couldn't load the pictures."}</span>
                   <Button variant="outline" size="sm" onClick={retry}>Try again</Button>
                 </div>
               </GalleryBoxes>
             )} />
  );
}

/** The gallery's boxes at its exact size, empty, with `children` over them. */
function GalleryBoxes({ media, compact = false, className, children }: Props & { children: ReactNode }) {
  const shown = media.filter(isVisual);
  const audio = media.length - shown.length;
  const layout = layoutFor(shown.length);
  const first = shown[0];
  const boxes = shown.length === 1 && first
    ? <div aria-hidden="true" className="rounded-lg bg-muted" style={singleBox(first.width && first.height ? { w: first.width, h: first.height } : null, compact)} />
    : shown.length > 1
      ? (
        <div aria-hidden="true" style={{ aspectRatio: layout.aspect, width: groupWidth(layout, compact) }} className={cn("grid gap-1 overflow-hidden rounded-lg", layout.cols)}>
          {shown.slice(0, layout.tiles).map((m, i) => <div key={m.id ?? m.url ?? i} className="bg-muted" />)}
        </div>
      )
      : null;
  return (
    <div className={cn("space-y-2", className)}>
      {boxes && <div className="relative w-fit max-w-full [&>[aria-hidden]]:max-w-full">{boxes}{children}</div>}
      {!boxes && children}
      {Array.from({ length: audio }, (_, i) => <div key={i} aria-hidden="true" className="h-14 rounded-lg bg-muted" />)}
    </div>
  );
}

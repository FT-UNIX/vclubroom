import { type ComponentProps, lazy, Suspense } from "react";
import { cn } from "@/shared/lib/utils";
import { DeferredBoundary } from "@/shared/ui/deferredBoundary";
import { groupWidth, isVisual, layoutFor, singleBox } from "./galleryLayout";
import type { MediaGallery as Eager } from "./MediaGallery";

// The gallery's code (tiles, the viewer's hookup, audio players) loads with the first post that has pictures, not with
// every Community visit (its size budget, 260 KB)
const Gallery = lazy(() => import("./MediaGallery").then((m) => ({ default: m.MediaGallery })));

/**
 * MediaGallery, on demand. Until its code is here (the first time in a visit), boxes of exactly its size hold the place
 * (the same layout rules and the pictures' own sizes), so nothing moves when it arrives; the pictures load into it as
 * they always do. A gallery whose code can't load is left out, with the boundary's toast (or the update bar).
 */
export function MediaGallery(props: ComponentProps<typeof Eager>) {
  return (
    <DeferredBoundary fallback={null} onFailed={() => {}}>
      <Suspense fallback={<GalleryPlaceholder media={props.media} compact={!!props.compact} className={props.className} />}>
        <Gallery {...props} />
      </Suspense>
    </DeferredBoundary>
  );
}

function GalleryPlaceholder({ media, compact, className }: { media: ComponentProps<typeof Eager>["media"]; compact: boolean; className?: string }) {
  const shown = media.filter(isVisual);
  const audio = media.length - shown.length;
  const layout = layoutFor(shown.length);
  const first = shown[0];
  return (
    <div aria-hidden="true" className={cn("space-y-2", className)}>
      {shown.length === 1 && first && (
        <div className="rounded-lg bg-muted" style={singleBox(first.width && first.height ? { w: first.width, h: first.height } : null, compact)} />
      )}
      {shown.length > 1 && (
        <div style={{ aspectRatio: layout.aspect, width: groupWidth(layout, compact) }} className={cn("grid gap-1 overflow-hidden rounded-lg", layout.cols)}>
          {shown.slice(0, layout.tiles).map((m, i) => <div key={m.id ?? m.url ?? i} className="bg-muted" />)}
        </div>
      )}
      {Array.from({ length: audio }, (_, i) => <div key={i} className="h-14 rounded-lg bg-muted" />)}
    </div>
  );
}

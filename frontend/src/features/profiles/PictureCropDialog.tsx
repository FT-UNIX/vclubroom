import { useEffect, useRef, useState } from "react";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import { type Crop, clampCrop, initialCrop, MAX_ZOOM, MIN_ZOOM, sourceRect, zoomTo } from "./cropMath";

const MAX_FRAME = 256;      // on screen
/** PW-176 (#1074): the dialog's content is 4rem narrower than the screen (margins and padding); never wider than that. */
const frameFor = (width: number) => Math.max(160, Math.min(MAX_FRAME, Math.floor(width - 64)));
const OUTPUT = 512;         // saved: 512×512 (E42-S01)
const STEP = 10;            // arrow keys, in frame pixels

/**
 * Crop a new profile picture (E42-S01): a round mask shows what everyone will see; drag or use the arrow keys to move
 * it, the slider to zoom. Saves a 512×512 PNG. Drawing to a canvas keeps a GIF's first frame only, as intended.
 */
/** For lazyDialog (#1556): the crop dialog while `open`, for the file just picked. */
export function PictureCrop({ open, onClose, ...props }: { open: boolean; onClose: () => void; file: File | null; onSave: (picture: File) => void; saving: boolean }) {
  return <PictureCropDialog {...props} file={open ? props.file : null} onCancel={onClose} />;
}

export function PictureCropDialog({ file, onCancel, onSave, saving }: {
  file: File | null;
  onCancel: () => void;
  onSave: (picture: File) => void;
  saving: boolean;
}) {
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [crop, setCrop] = useState<Crop>({ zoom: 1, x: 0, y: 0 });
  const [failed, setFailed] = useState(false);
  const drag = useRef<{ x: number; y: number; crop: Crop } | null>(null);
  // Chosen once per dialog: the crop is kept in frame pixels, so the frame doesn't change under it
  const [frame] = useState(() => frameFor(typeof window === "undefined" ? MAX_FRAME + 64 : window.innerWidth));

  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { setImage(img); setFailed(false); setCrop(initialCrop(img.naturalWidth, img.naturalHeight, frame)); };
    img.onerror = () => setFailed(true);
    img.src = url;
    return () => { URL.revokeObjectURL(url); setImage(null); };
  }, [file, frame]);

  const w = image?.naturalWidth ?? 1;
  const h = image?.naturalHeight ?? 1;
  const move = (dx: number, dy: number) => setCrop((c) => clampCrop({ ...c, x: c.x + dx, y: c.y + dy }, w, h, frame));
  const scale = Math.max(frame / w, frame / h) * crop.zoom;

  function save() {
    if (!image || saving) return;
    const canvas = document.createElement("canvas");
    canvas.width = OUTPUT;
    canvas.height = OUTPUT;
    const { sx, sy, size } = sourceRect(crop, w, h, frame);
    canvas.getContext("2d")?.drawImage(image, sx, sy, size, size, 0, 0, OUTPUT, OUTPUT);
    canvas.toBlob((blob) => blob && onSave(new File([blob], "profile-picture.png", { type: "image/png" })), "image/png");
  }

  return (
    <Dialog open={!!file} onOpenChange={(open) => { if (!open && !saving) onCancel(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Crop your picture</DialogTitle>
          <DialogDescription>Drag it, or use the arrow keys, to choose what shows in the circle.</DialogDescription>
        </DialogHeader>
        {failed ? (
          <p role="alert" className="text-sm text-destructive-ink">This file isn't a picture we can open. Use JPG, PNG, GIF or WebP.</p>
        ) : (
          <div className="flex flex-col items-center gap-4">
            <div role="group" aria-roledescription="crop area" aria-label="Picture to crop. Arrow keys move it." tabIndex={0}
                 className="relative cursor-move touch-none overflow-hidden rounded-lg bg-muted outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
                 style={{ width: frame, height: frame }}
                 onKeyDown={(e) => {
                   const d = { ArrowLeft: [STEP, 0], ArrowRight: [-STEP, 0], ArrowUp: [0, STEP], ArrowDown: [0, -STEP] }[e.key];
                   if (d) { e.preventDefault(); move(d[0]!, d[1]!); }
                 }}
                 onPointerDown={(e) => { e.currentTarget.setPointerCapture?.(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, crop }; }}
                 onPointerMove={(e) => {
                   const start = drag.current;
                   if (start) setCrop(clampCrop({ ...start.crop, x: start.crop.x + e.clientX - start.x, y: start.crop.y + e.clientY - start.y }, w, h, frame));
                 }}
                 onPointerUp={() => { drag.current = null; }}>
              {image && (
                <img src={image.src} alt="" draggable={false} className="pointer-events-none absolute max-w-none select-none"
                     style={{ left: crop.x, top: crop.y, width: w * scale, height: h * scale }} />
              )}
              <div aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-full shadow-[0_0_0_999px_rgb(0_0_0/0.55)]" />
            </div>
            <label className="flex w-full max-w-64 items-center gap-3 text-sm">
              Zoom
              <input type="range" min={MIN_ZOOM} max={MAX_ZOOM} step={0.05} value={crop.zoom} aria-label="Zoom" className="flex-1"
                     onChange={(e) => setCrop((c) => zoomTo(c, Number(e.target.value), w, h, frame))} />
            </label>
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onCancel} disabled={saving}>Cancel</Button>
          <Button type="button" onClick={save} disabled={!image} busy={saving}>{saving ? "Saving…" : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

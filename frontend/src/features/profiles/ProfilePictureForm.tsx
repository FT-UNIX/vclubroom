import { Link } from "@/shared/navigation";
import { ChevronDownIcon, Loader2Icon } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { useMe } from "@/features/auth";
import { fileProblem, IMAGE_ACCEPT, PICTURE_HINT, tooBig, uploadMedia, UploadTooLarge } from "@/features/media";
import { Button, buttonVariants } from "@/shared/ui/button";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/shared/ui/dropdown-menu";
import { useChoosePicture, useDeleteUploadedPicture, useMyPicture, useUploadPicture } from "./api";
import { lazyDialog } from "@/shared/ui/lazyDialog";

// The size budget (#1556): cropping a picked picture and deleting the upload load when they're first needed
const Crop = lazyDialog(() => import("./PictureCropDialog").then((m) => m.PictureCrop));
const Confirm = lazyDialog(() => import("@/shared/ui/ConfirmDialog").then((m) => m.ConfirmDialog));
import { UNDO_MS } from "@/shared/ui/useUndoable";
import { toastError } from "@/shared/ui/toastError";

const SOURCE_TEXT = { FORTY_TWO: "From your 42 profile", UPLOAD: "Uploaded by you", INITIALS: "Initials" } as const;

/**
 * Settings › Profile › picture (E42-S01): the picture as everyone sees it and where it comes from, "Change picture" with
 * only the choices that make sense right now, and "Remove picture" for initials. An upload stays stored while another
 * picture shows, so it can come back; "Delete uploaded picture" removes it for good.
 */
export function ProfilePictureForm() {
  const { data: me } = useMe();
  const { data: picture } = useMyPicture();
  const choose = useChoosePicture();
  const upload = useUploadPicture();
  const deleteUpload = useDeleteUploadedPicture();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);     // IV14-1: at the picker, before anything uploads
  const source = picture?.source ?? "INITIALS";
  const failed = (e: Error) => toastError(e, "change your picture");
  const changed = () => toast.success("Picture changed.");
  const [deleting, setDeleting] = useState(false);

  /** Initials now, with Undo back to what showed before (as links do). */
  function removePicture() {
    const before = source;
    choose.mutate("INITIALS", {
      onError: failed,
      onSuccess: () => toast("Picture removed.", {
        duration: UNDO_MS, action: { label: "Undo", onClick: () => choose.mutate(before, { onError: failed }) },
      }),
    });
  }

  async function save(cropped: File) {
    setUploading(true);
    try {
      const mediaId = await uploadMedia(cropped, "PROFILE_PICTURE");
      await upload.mutateAsync(mediaId);
      setFile(null);
      toast.success("Picture changed.");                         // SM-2's wording for every picture choice
    } catch (e) {
      toast.error(e instanceof UploadTooLarge ? tooBig(cropped.name, "image") : "Couldn't upload the picture. Try again.");
    } finally {
      setUploading(false);
    }
  }

  // HR-2: what this form opens on demand, warmed before it's needed and shown as busy while it's still coming
  const warmCrop = () => void Crop.preload().catch(() => undefined);
  const warmDialogs = () => { warmCrop(); void Confirm.preload().catch(() => undefined); };
  const loading = [Crop.useLoading(file !== null), Confirm.useLoading(deleting)].some(Boolean);

  return (
    <section aria-labelledby="picture-heading" className="space-y-3">
      <h2 id="picture-heading" className="text-sm font-medium">Picture</h2>
      <div className="flex flex-wrap items-center gap-4">
        <div className="flex flex-col items-center gap-1.5">
          <span className="[&>[data-slot=avatar]]:size-24 [&_[data-slot=avatar-fallback]]:text-2xl">
            <ClubAvatar name={me?.displayName ?? me?.login ?? ""} url={picture?.url} size="lg" alt="Your profile picture" />
          </span>
          <span className="text-xs text-muted-foreground">{SOURCE_TEXT[source]}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <DropdownMenu>
            {/* HR-2 (PT-30): pointing at or focusing it warms the crop and the delete confirm; busy while one loads */}
            <DropdownMenuTrigger className={buttonVariants({ variant: "outline" })} onPointerEnter={warmDialogs} onFocus={warmDialogs}
                                 aria-busy={loading || undefined}>
              Change picture {loading
                ? <Loader2Icon aria-hidden="true" className="animate-spin motion-reduce:animate-none" />
                : <ChevronDownIcon aria-hidden="true" />}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem onClick={() => { warmCrop(); input.current?.click(); }}>Upload a picture</DropdownMenuItem>
              {picture?.fortyTwoUrl && source !== "FORTY_TWO" && (
                <DropdownMenuItem onClick={() => choose.mutate("FORTY_TWO", { onError: failed, onSuccess: changed })}>Use my 42 picture</DropdownMenuItem>
              )}
              {picture?.uploadedUrl && source !== "UPLOAD" && (
                <DropdownMenuItem onClick={() => choose.mutate("UPLOAD", { onError: failed, onSuccess: changed })}>Use my uploaded picture</DropdownMenuItem>
              )}
              {picture?.uploadedUrl && (
                <>
                  <DropdownMenuSeparator />
                  {/* R7B-7: never on one click; it's gone for good */}
                  <DropdownMenuItem variant="destructive" onClick={() => setDeleting(true)}>Delete uploaded picture…</DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
          {source !== "INITIALS" && (
            <Button type="button" variant="ghost" disabled={choose.isPending}
                    onClick={() => removePicture()}>Remove picture</Button>
          )}
        </div>
      </div>
      {problem && <p role="alert" className="text-sm text-destructive-ink">{problem}</p>}
      <p className="text-xs text-muted-foreground">
        {PICTURE_HINT} Pictures follow the <Link to="/rules" className="text-link underline underline-offset-4">community rules</Link>.
      </p>
      <input ref={input} type="file" accept={IMAGE_ACCEPT} className="hidden" aria-label="Picture file"
             onChange={(e) => {
               const picked = e.target.files?.[0] ?? null;
               if (picked) warmCrop();
               e.target.value = "";
               // IV14-1 (PT-32): a too-big or wrong file is refused here, never uploaded in full on a phone first
               const wrong = picked && fileProblem(picked, true);
               setProblem(wrong || null);
               setFile(wrong ? null : picked);
             }} />
      <Crop.Dialog open={file !== null} file={file} saving={uploading} onClose={() => setFile(null)} onSave={(cropped) => void save(cropped)} />
      <Confirm.Dialog open={deleting} onClose={() => setDeleting(false)} title="Delete your uploaded picture?"
                     description="It's removed for good. To use it again, upload it again."
                     confirmLabel="Delete picture" busyLabel="Deleting…" action="delete the picture"
                     onConfirm={() => deleteUpload.mutateAsync(undefined).then(() => { toast.success("Picture deleted."); })} />
    </section>
  );
}

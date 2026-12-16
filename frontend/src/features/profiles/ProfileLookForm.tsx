import { CheckIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useUnsaved } from "@/shared/lib/unsaved";
import { toast } from "sonner";
import { MediaPicker } from "@/features/media";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { useUndoable } from "@/shared/ui/useUndoable";
import { ACCENTS, type AccentName, DEFAULT_ACCENT } from "./accents";
import { type ProfileLook, useProfileLook, useSaveProfileLook } from "./api";
import { toastError } from "@/shared/ui/toastError";

/** Settings › Profile (E32-S09): banner and accent of my profile. Links have their own editor (E42-S03). */
export function ProfileLookForm({ userId }: { userId: string }) {
  const { data: look } = useProfileLook(userId);
  const save = useSaveProfileLook(userId);
  const [accent, setAccent] = useState<string>(DEFAULT_ACCENT);
  const [banner, setBanner] = useState<string | undefined>();
  const [uploading, setUploading] = useState(false);
  const [pickerKey, setPickerKey] = useState(0);
  const undo = useUndoable();                                   // E57-S03: removing the banner offers Undo
  const removing = undo.isHidden("banner");
  const saved = useRef(look);                                   // what the delayed removal saves alongside
  // IV17-3 (#1385): Settings › Profile asks before leaving with an unsaved accent or banner
  useUnsaved("look", !!look && (accent !== (look.accent ?? DEFAULT_ACCENT) || (removing ? undefined : banner) !== look.bannerMediaId));
  useEffect(() => { saved.current = look; }, [look]);

  const filled = useRef(false);
  useEffect(() => {                                            // once: later saves mustn't undo what's being edited
    if (!look || filled.current) return;
    filled.current = true;
    setAccent((current) => (current === DEFAULT_ACCENT ? look.accent ?? DEFAULT_ACCENT : current));
    setBanner((current) => current ?? look.bannerMediaId);
  }, [look]);

  function submit(next: Partial<ProfileLook> = {}) {
    if (save.isPending || uploading) return;            // M-8: busy keeps focus, so Enter can still ask
    save.mutate({ accent, links: look?.links ?? [], bannerMediaId: removing ? undefined : banner, ...next }, {   // links as saved
      onSuccess: () => { toast.success("Look saved."); setPickerKey((k) => k + 1); },          // SM-2
      onError: (e) => toastError(e, "save the look"),
    });
  }

  return (
    <form noValidate className="max-w-lg space-y-4" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Accent colour</legend>
        <div className="flex flex-wrap gap-2">
          {(Object.keys(ACCENTS) as AccentName[]).map((name) => (
            // #1814 (FC-3): the chosen one says so without colour too, a check and a border, which forced colours keep
            // (the ring is a box-shadow, which they drop); every fill holds white at 4.5:1 or more
            <button key={name} type="button" aria-pressed={accent === name} aria-label={ACCENTS[name].label} title={ACCENTS[name].label}
                    onClick={() => setAccent(name)} style={{ backgroundColor: ACCENTS[name].fill }}
                    // #1848 (LY-5): 44 px on touch; a hit box round a 32 px swatch would reach over its neighbours across the 8 px gap
                    className={cn("inline-flex size-8 pointer-coarse:size-11 items-center justify-center rounded-full text-white ring-offset-2 ring-offset-background",
                      accent === name && "border-2 border-foreground ring-2 ring-foreground")}>
              {accent === name && <CheckIcon aria-hidden="true" className="size-4" />}
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Banner</legend>
        {look?.bannerUrl && banner === look.bannerMediaId && !removing && (
          <div className="flex items-center gap-2">
            <img src={look.bannerUrl} alt="Your current banner" className="h-16 w-40 rounded-md object-cover" />
            <Button type="button" variant="outline" size="sm" onClick={() => undo.run("banner", { action: "remove the banner",
                      message: "Banner removed.",
                      // the saved accent and links, not this form's unsaved ones
                      commit: () => save.mutateAsync({ accent: saved.current?.accent, links: saved.current?.links ?? [], bannerMediaId: undefined }),
                      onCommitted: () => setBanner(undefined),
                    })}>
              Remove
            </Button>
          </div>
        )}
        <MediaPicker key={pickerKey} purpose="PROFILE_BANNER" max={1}
                     onChange={(ids, busy) => { setUploading(busy); if (ids[0]) setBanner(ids[0]); }} />
        <p className="text-xs text-muted-foreground">Without a banner, your profile's header uses your accent colour.</p>
      </fieldset>
      {/* R7B-6: only when the accent or banner differs from what's saved */}
      <Button type="submit" disabled={!save.isPending && !uploading && accent === (look?.accent ?? DEFAULT_ACCENT) && (removing ? undefined : banner) === look?.bannerMediaId} busy={save.isPending || uploading}>{uploading ? "Uploading…" : "Save look"}</Button>
    </form>
  );
}

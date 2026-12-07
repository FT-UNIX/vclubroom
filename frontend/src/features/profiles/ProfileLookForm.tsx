import { PlusIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { MediaPicker } from "@/features/media";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { ACCENTS, type AccentName, DEFAULT_ACCENT } from "./accents";
import { type ProfileLook, useProfileLook, useSaveProfileLook } from "./api";

const MAX_LINKS = 5;

/** Settings › Profile (E32-S09): banner, accent and links of my profile. */
export function ProfileLookForm({ userId }: { userId: string }) {
  const { data: look } = useProfileLook(userId);
  const save = useSaveProfileLook(userId);
  const [accent, setAccent] = useState<string>(DEFAULT_ACCENT);
  const [links, setLinks] = useState<{ label?: string; url?: string }[]>([]);
  const [banner, setBanner] = useState<string | undefined>();
  const [uploading, setUploading] = useState(false);
  const [pickerKey, setPickerKey] = useState(0);

  const filled = useRef(false);
  useEffect(() => {                                            // once: later saves mustn't undo what's being edited
    if (!look || filled.current) return;
    filled.current = true;
    setAccent((current) => (current === DEFAULT_ACCENT ? look.accent ?? DEFAULT_ACCENT : current));
    setLinks((current) => (current.length ? current : look.links ?? []));
    setBanner((current) => current ?? look.bannerMediaId);
  }, [look]);

  function submit(next: Partial<ProfileLook> = {}) {
    save.mutate({ accent, links: links.filter((l) => l.url?.trim()), bannerMediaId: banner, ...next }, {
      onSuccess: () => { toast.success("Profile updated"); setPickerKey((k) => k + 1); },
      onError: (e) => toast.error(e.message),
    });
  }

  return (
    <form noValidate className="max-w-lg space-y-4" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Accent colour</legend>
        <div className="flex flex-wrap gap-2">
          {(Object.keys(ACCENTS) as AccentName[]).map((name) => (
            <button key={name} type="button" aria-pressed={accent === name} aria-label={ACCENTS[name].label} title={ACCENTS[name].label}
                    onClick={() => setAccent(name)} style={{ backgroundColor: ACCENTS[name].fill }}
                    className={cn("size-8 rounded-full ring-offset-2 ring-offset-background", accent === name && "ring-2 ring-foreground")} />
          ))}
        </div>
      </fieldset>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Banner</legend>
        {look?.bannerUrl && banner === look.bannerMediaId && (
          <div className="flex items-center gap-2">
            <img src={look.bannerUrl} alt="Your current banner" className="h-16 w-40 rounded-md object-cover" />
            <Button type="button" variant="outline" size="sm" onClick={() => { setBanner(undefined); submit({ bannerMediaId: undefined }); }}>
              Remove
            </Button>
          </div>
        )}
        <MediaPicker key={pickerKey} purpose="PROFILE_BANNER" accept="image/*" max={1}
                     onChange={(ids, busy) => { setUploading(busy); if (ids[0]) setBanner(ids[0]); }} />
        <p className="text-xs text-muted-foreground">Without a banner, your profile's header uses your accent colour.</p>
      </fieldset>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Links</legend>
        {links.map((link, i) => (
          <div key={i} className="flex gap-2">
            <Input aria-label={`Link ${i + 1} label`} placeholder="Label (GitHub, website…)" maxLength={30} value={link.label ?? ""} className="w-40"
                   onChange={(e) => setLinks((ls) => ls.map((l, j) => (j === i ? { ...l, label: e.target.value } : l)))} />
            <Input aria-label={`Link ${i + 1} address`} type="url" placeholder="https://" value={link.url ?? ""}
                   onChange={(e) => setLinks((ls) => ls.map((l, j) => (j === i ? { ...l, url: e.target.value } : l)))} />
            <Button type="button" variant="ghost" size="icon" aria-label={`Remove link ${i + 1}`}
                    onClick={() => setLinks((ls) => ls.filter((_, j) => j !== i))}><XIcon aria-hidden="true" /></Button>
          </div>
        ))}
        {links.length < MAX_LINKS && (
          <Button type="button" variant="outline" size="sm" onClick={() => setLinks((ls) => [...ls, { label: "", url: "" }])}>
            <PlusIcon aria-hidden="true" /> Add a link
          </Button>
        )}
      </fieldset>
      <Button type="submit" disabled={save.isPending || uploading}>{uploading ? "Uploading…" : "Save look"}</Button>
    </form>
  );
}

import { useEffect, useState } from "react";
import { useFieldFailures } from "@/shared/ui/fieldFailures";
import { useUnsaved } from "@/shared/lib/unsaved";
import { Link } from "@/shared/navigation";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { Field, FieldLabel } from "@/shared/ui/field";
import { Textarea } from "@/shared/ui/textarea";
import { useChangeBio, useProfile } from "./api";
import { CharacterCount, counterShown, overLimitError, textLength } from "@/shared/ui/CharacterCount";
import { toastError } from "@/shared/ui/toastError";

const MAX = 500;

/** Settings › Profile (E24-S01): the few lines on my profile page. */
export function BioForm({ login }: { login: string }) {
  const { data: profile } = useProfile(login);
  const change = useChangeBio(login);
  const [bio, setBio] = useState("");
  const saved = profile?.person?.bio ?? "";
  useEffect(() => setBio(saved), [saved]);
  const tooLong = textLength(bio.trim()) > MAX;
  const [long, setLong] = useState(false);                 // PP-1: tried to save over the limit
  // #1704 (PT-31): if the server counts it over its limit anyway, the same line at the field, keeping the text
  const failures = useFieldFailures({ words: { bio: { tooLong: overLimitError(textLength(bio.trim()), MAX) ?? `Use ${MAX.toLocaleString("en")} characters or fewer.` } }, ids: { bio: "bio" } });
  const bioError = long && tooLong ? overLimitError(textLength(bio.trim()), MAX) : failures.errors.bio;
  // EF-1c (#1582): what's typed survives logging back in
  useUnsaved("bio", bio !== saved, { snapshot: () => bio, restore: (value) => setBio(String(value)) });

  return (
    <form className="max-w-lg space-y-3" onSubmit={(event) => {
      event.preventDefault();
      if (change.isPending) return;                     // M-8: busy keeps focus, so Enter can still ask
      // PP-1 (PT-31, as FM-1): Save stays enabled; over the limit it says so at the field instead of sending
      if (tooLong) { setLong(true); document.getElementById("bio")?.focus(); return; }
      change.mutate(bio, { onSuccess: () => toast.success("Bio saved."), onError: (error) => { if (!failures.show(error)) toastError(error, "save your bio"); } });
    }}>
      <Field>
        <FieldLabel htmlFor="bio">About you (optional)</FieldLabel>
        <Textarea id="bio" rows={4} value={bio} placeholder="What you're into, what you study, what to ask you about…"
                  aria-invalid={!!bioError || undefined}
                  aria-describedby={[counterShown(textLength(bio.trim()), MAX) && "bio-count", bioError && "bio-error"].filter(Boolean).join(" ") || undefined}
                  onChange={(event) => { setBio(event.target.value); failures.clear("bio"); }} />
        <CharacterCount id="bio-count" length={textLength(bio.trim())} limit={MAX} />
        {bioError && <span id="bio-error" className="text-xs font-medium text-destructive-ink">{bioError}</span>}
      </Field>
      <div className="flex gap-2">
        <Button type="submit" disabled={bio === saved} busy={change.isPending}>Save</Button>
        <Link to={`/u/${login}`} className="inline-flex items-center self-center text-link text-sm underline underline-offset-4 pointer-coarse:min-h-11">See my profile</Link>
      </div>
    </form>
  );
}

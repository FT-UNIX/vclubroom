import { useEffect, useState } from "react";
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
  // EF-1c (#1582): what's typed survives logging back in
  useUnsaved("bio", bio !== saved, { snapshot: () => bio, restore: (value) => setBio(String(value)) });

  return (
    <form className="max-w-lg space-y-3" onSubmit={(event) => {
      event.preventDefault();
      if (change.isPending) return;                     // M-8: busy keeps focus, so Enter can still ask
      // PP-1 (PT-31, as FM-1): Save stays enabled; over the limit it says so at the field instead of sending
      if (tooLong) { setLong(true); document.getElementById("bio")?.focus(); return; }
      change.mutate(bio, { onSuccess: () => toast.success("Bio saved."), onError: (error) => toastError(error, "save your bio") });
    }}>
      <Field>
        <FieldLabel htmlFor="bio">About you</FieldLabel>
        <Textarea id="bio" rows={4} value={bio} placeholder="What you're into, what you study, what to ask you about…"
                  aria-invalid={long && tooLong}
                  aria-describedby={[counterShown(textLength(bio.trim()), MAX) && "bio-count", long && tooLong && "bio-error"].filter(Boolean).join(" ") || undefined}
                  onChange={(event) => setBio(event.target.value)} />
        <CharacterCount id="bio-count" length={textLength(bio.trim())} limit={MAX} />
        {long && tooLong && <span id="bio-error" className="text-xs font-medium text-destructive-ink">{overLimitError(textLength(bio.trim()), MAX)}</span>}
      </Field>
      <div className="flex gap-2">
        <Button type="submit" disabled={bio === saved} busy={change.isPending}>Save</Button>
        <Link to={`/u/${login}`} className="text-link self-center text-sm underline underline-offset-4">See my profile</Link>
      </div>
    </form>
  );
}

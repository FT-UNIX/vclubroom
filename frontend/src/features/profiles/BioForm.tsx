import { useEffect, useState } from "react";
import { Link } from "@/shared/navigation";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { Field, FieldLabel } from "@/shared/ui/field";
import { Textarea } from "@/shared/ui/textarea";
import { useChangeBio, useProfile } from "./api";
import { describeError } from "@/shared/api/errors";

const MAX = 500;

/** Settings › Profile (E24-S01): the few lines on my profile page. */
export function BioForm({ login }: { login: string }) {
  const { data: profile } = useProfile(login);
  const change = useChangeBio(login);
  const [bio, setBio] = useState("");
  const saved = profile?.person?.bio ?? "";
  useEffect(() => setBio(saved), [saved]);
  const length = bio.trim().length;

  return (
    <form className="max-w-lg space-y-3" onSubmit={(event) => {
      event.preventDefault();
      change.mutate(bio, { onSuccess: () => toast.success("Profile saved."), onError: (error) => toast.error(describeError(error)) });
    }}>
      <Field>
        <FieldLabel htmlFor="bio">About you</FieldLabel>
        <Textarea id="bio" rows={4} value={bio} placeholder="What you're into, what you study, what to ask you about…"
                  aria-describedby="bio-count" onChange={(event) => setBio(event.target.value)} />
        <p id="bio-count" className={length > MAX ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
          {length} / {MAX}
        </p>
      </Field>
      <div className="flex gap-2">
        <Button type="submit" disabled={length > MAX || bio === saved || change.isPending}>Save</Button>
        <Link to={`/u/${login}`} className="text-link self-center text-sm underline underline-offset-4">See my profile</Link>
      </div>
    </form>
  );
}

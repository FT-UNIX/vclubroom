import { useState } from "react";
import { useLocation, useNavigate } from "@/shared/navigation";
import { toast } from "sonner";
import { ApiError } from "@/shared/api/errors";
import { Button } from "@/shared/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { type Club, useChangeClubSlug } from "./api";
import { failureLine } from "@/shared/api/errors";

const PATTERN = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;

/** E04-S05: the club's address. Old addresses keep working: they lead here. */
export function ClubAddressForm({ club }: { club: Club }) {
  const [slug, setSlug] = useState(club.slug ?? "");
  const [error, setError] = useState<string | null>(null);
  const change = useChangeClubSlug(club.id ?? "");
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const next = slug.trim().toLowerCase();
  const valid = PATTERN.test(next);
  const [tried, setTried] = useState(false);
  const showRule = (!!next || tried) && !valid;

  function save(event: React.FormEvent) {
    event.preventDefault();
    if (change.isPending || next === club.slug) return;                 // unchanged: a quiet no-op
    if (!valid) { setTried(true); document.getElementById("club-slug")?.focus(); return; }   // #1702: the rule, at the field
    setError(null);
    change.mutate(next, {
      onSuccess: (updated) => {
        toast.success("Address changed. Old links still work.");
        void navigate(pathname.replace(`/c/${club.slug}`, `/c/${updated.slug}`), { replace: true });
      },
      onError: (e) => setError(e instanceof ApiError && e.code === "SLUG_TAKEN" ? "Another club uses that address." : failureLine(e, "change the address")),
    });
  }

  return (
    <form onSubmit={save} aria-labelledby="address-heading" className="mt-8 max-w-2xl space-y-3 border-t pt-6">
      <h2 id="address-heading" className="text-base font-semibold">Address</h2>
      <Field data-invalid={!!error || showRule}>
        <FieldLabel htmlFor="club-slug">Club address</FieldLabel>
        <div className="flex items-center gap-1 text-sm">
          <span className="text-muted-foreground">/c/</span>
          <Input id="club-slug" value={slug} onChange={(e) => setSlug(e.target.value)} aria-invalid={!!error || showRule}
                 autoCapitalize="none" spellCheck={false} maxLength={40} className="max-w-xs" />
        </div>
        <FieldDescription>3–40 characters: lowercase letters, digits and hyphens. Old links keep working.</FieldDescription>
        {showRule && <FieldError errors={[{ message: "Use 3 to 40 lowercase letters, digits and hyphens, not starting or ending with a hyphen." }]} />}
        {error && <FieldError errors={[{ message: error }]} />}
      </Field>
      <Button type="submit" variant="outline" busy={change.isPending}>
        {change.isPending ? "Changing…" : "Change address"}
      </Button>
    </form>
  );
}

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

  function save(event: React.FormEvent) {
    event.preventDefault();
    if (!valid || next === club.slug) return;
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
      <Field data-invalid={!!error || (!!next && !valid)}>
        <FieldLabel htmlFor="club-slug">Club address</FieldLabel>
        <div className="flex items-center gap-1 text-sm">
          <span className="text-muted-foreground">/c/</span>
          <Input id="club-slug" value={slug} onChange={(e) => setSlug(e.target.value)} aria-invalid={!!error || (!!next && !valid)}
                 autoCapitalize="none" spellCheck={false} maxLength={40} className="max-w-xs" />
        </div>
        <FieldDescription>3–40 characters: lowercase letters, digits and hyphens. Old links keep working.</FieldDescription>
        {next && !valid && <FieldError errors={[{ message: "Use lowercase letters, digits and hyphens (not at the start or end)." }]} />}
        {error && <FieldError errors={[{ message: error }]} />}
      </Field>
      <Button type="submit" variant="outline" disabled={!valid || next === club.slug || change.isPending}>
        {change.isPending ? "Changing…" : "Change address"}
      </Button>
    </form>
  );
}

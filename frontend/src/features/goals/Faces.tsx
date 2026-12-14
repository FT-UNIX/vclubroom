import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import type { GoalItem } from "./api";
import { personName } from "@/shared/lib/bidi";

/** The faces of those who finished, never of those who haven't (E36-S01). */
export function Faces({ people, more = 0 }: { people?: GoalItem["finishers"]; more?: number }) {
  if (!people?.length) return null;
  return (
    <span className="inline-flex items-center -space-x-1.5" aria-label={`Finished by ${people.map((p) => personName(p)).join(", ")}${more > 0 ? ` and ${more} more` : ""}`}>
      {people.map((p) => (
        <span key={p.id} aria-hidden="true" className="rounded-full ring-2 ring-background"><ClubAvatar name={p.displayName ?? p.login ?? ""} url={p.avatarUrl} size="sm" /></span>
      ))}
      {more > 0 && <span aria-hidden="true" className="pl-2.5 text-xs text-muted-foreground">+{more}</span>}
    </span>
  );
}

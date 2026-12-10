import { InfoIcon, XIcon } from "lucide-react";
import { Link } from "@/shared/navigation";
import { forgetPeopleMovedHint, usePeopleMovedHint } from "@/shared/lib/peopleMovedHint";
import { Button } from "@/shared/ui/button";

/**
 * PM-7's one-time note at the top of Community, phones only, for whoever used Community's People section. Following
 * its Open People ends it too: they've learned where People lives.
 */
export function PeopleMovedHint() {
  if (!usePeopleMovedHint()) return null;
  return (
    <div className="flex items-center gap-3 rounded-xl border bg-card py-2 pr-1 pl-3 text-sm sm:hidden">
      <InfoIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      <p className="min-w-0 flex-1">
        People is now in Messages.{" "}
        <Link to="/people" onClick={forgetPeopleMovedHint} className="font-semibold text-link underline underline-offset-4">Open People</Link>
      </p>
      <Button variant="ghost" size="icon" className="pointer-coarse:size-11" aria-label="Dismiss" onClick={forgetPeopleMovedHint}><XIcon /></Button>
    </div>
  );
}

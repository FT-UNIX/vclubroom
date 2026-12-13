import { Link } from "@/shared/navigation";
import { cn } from "@/shared/lib/utils";
import { type FollowVisibility, useChooseFollowPrivacy, useFollowPrivacy } from "./api";
import { toastError } from "@/shared/ui/toastError";

const OPTIONS: { value: FollowVisibility; label: string }[] = [
  { value: "EVERYONE", label: "Everyone" }, { value: "FOLLOWED", label: "People I follow" }, { value: "ONLY_ME", label: "Only me" },
];

/** Settings › Privacy › Followers (E42-S08): one setting for both lists, and links to mine. */
export function FollowPrivacyForm({ login }: { login: string }) {
  const { data: visibility } = useFollowPrivacy();
  const choose = useChooseFollowPrivacy();
  return (
    <div className="space-y-3">
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Who can see my followers and who I follow</legend>
        <div className="inline-flex flex-wrap rounded-lg border p-0.5">
          {OPTIONS.map((o) => (
            <button key={o.value} type="button" aria-pressed={visibility === o.value} disabled={!visibility || choose.isPending}
                    onClick={() => visibility !== o.value && choose.mutate(o.value, { onError: (e) => toastError(e, "save “Who can see my followers and who I follow”") })}
                    className={cn("rounded-md px-3 py-1 text-sm pointer-coarse:min-h-11", visibility === o.value ? "bg-muted font-medium" : "text-muted-foreground")}>
              {o.label}
            </button>
          ))}
        </div>
        <p className="text-sm text-muted-foreground">Your counts are hidden too when people can't see the lists.</p>
      </fieldset>
      <p className="flex gap-4 text-sm">
        <Link to={`/u/${login}/followers`} className="text-link underline underline-offset-4">See your followers</Link>
        <Link to={`/u/${login}/following`} className="text-link underline underline-offset-4">See who you follow</Link>
      </p>
    </div>
  );
}

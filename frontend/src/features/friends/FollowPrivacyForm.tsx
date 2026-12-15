import { Link } from "@/shared/navigation";
import { Skeleton } from "@/shared/ui/skeleton";
import { failedLoad } from "@/shared/ui/failedLoad";
import { useId } from "react";
import { useInstantSave } from "@/shared/ui/instantSave";
import { RadioGroup, RadioOption } from "@/shared/ui/radio-group";
import { type FollowVisibility, useChooseFollowPrivacy, useFollowPrivacy } from "./api";

const OPTIONS: { value: FollowVisibility; label: string }[] = [
  { value: "EVERYONE", label: "Everyone" }, { value: "FOLLOWED", label: "People I follow" }, { value: "ONLY_ME", label: "Only me" },
];

/** Settings › Privacy › Followers (E42-S08): one setting for both lists, and links to mine. */
export function FollowPrivacyForm({ login }: { login: string }) {
  const query = useFollowPrivacy();
  const visibility = query.data;
  const choose = useChooseFollowPrivacy();
  const { run, pending, note } = useInstantSave("Who can see my followers and who I follow");
  const id = useId();
  // PV-1 (#1439): never a position the server didn't send: a skeleton while it loads, and a failure says so with Try again
  if (query.isPending) return <Skeleton aria-hidden="true" className="h-24 rounded-xl" />;
  const failed = failedLoad(query, "this setting", { compact: true });
  if (failed || !visibility) return failed;
  return (
    <div className="space-y-3">
      {/* R7B-25: one of three, so a radio group (arrow keys, one stop), saved when changed (SM-2) */}
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <span id={`${id}-label`} className="text-sm font-medium">Who can see my followers and who I follow</span>
          {note}
        </div>
        <RadioGroup aria-labelledby={`${id}-label`} aria-describedby={`${id}-help`} className="flex flex-wrap gap-x-4 gap-y-0 text-sm"
                    // FC2-5: aria-disabled while it saves, so focus stays put
                    value={visibility} aria-disabled={pending || undefined}
                    // errors: useInstantSave says so, with Try again (SM-2)
                    onValueChange={(next) => { if (next !== visibility && !pending) run(() => choose.mutateAsync(next as FollowVisibility)); }}>
          {OPTIONS.map((o) => <RadioOption key={o.value} value={o.value} label={o.label} />)}
        </RadioGroup>
        <p id={`${id}-help`} className="text-sm text-muted-foreground">Your counts are hidden too when people can't see the lists.</p>
      </div>
      <p className="flex gap-4 text-sm">
        <Link to={`/u/${login}/followers`} className="text-link underline underline-offset-4">See your followers</Link>
        <Link to={`/u/${login}/following`} className="text-link underline underline-offset-4">See who you follow</Link>
      </p>
    </div>
  );
}

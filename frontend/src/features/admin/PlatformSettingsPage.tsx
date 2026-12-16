import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { PageHeader } from "@/shared/ui/PageHeader";
import { useFortyTwoLoginsReach, useFortyTwoLoginsSetting, useSwitchFortyTwoLogins } from "./api";
import { Radio, RadioFieldset } from "@/shared/ui/radio-group";
import { failedLoad } from "@/shared/ui/failedLoad";
import { Skeleton } from "@/shared/ui/skeleton";

type Mode = "SHOWN" | "HIDDEN";

/** /admin/settings (U-15): platform-wide choices. Copy: design lead. */
export function PlatformSettingsPage() {
  const setting = useFortyTwoLoginsSetting();
  const { data } = setting;
  const switchTo = useSwitchFortyTwoLogins();
  const [asking, setAsking] = useState<Mode | null>(null);
  const header = <PageHeader title="Settings" level={2} description="Choices that apply to everyone." />;
  // AD-2 (#1430): the heading always, then the choice once it's in, or why it isn't
  if (!data) return <>{header}{failedLoad(setting, "the settings") ?? <Skeleton className="h-40 max-w-xl" aria-hidden="true" />}</>;

  const options: { mode: Mode; label: string; hint: string }[] = [
    { mode: "SHOWN", label: "Shown to everyone", hint: "People can't hide their 42 login." },
    { mode: "HIDDEN", label: "Hidden unless the person shows it", hint: "Profiles show the Clubroom name. Each person can show their 42 login in Settings › Profile." },
  ];

  return (
    <>
      {header}
      {/* R7B-20 (#1465, account-labels.md AL-9): settings sit in groups (Clubs, People and labels, Calls, Community, Log in),
          so later ones land in theirs; the one built today is Log in's */}
      <section aria-labelledby="settings-log-in" className="max-w-xl">
      <h3 id="settings-log-in" className="mb-3 text-lg font-bold">Log in</h3>
      {/* The choice asks first (SwitchDialog), so the group shows the saved mode until it's confirmed */}
      <RadioFieldset legend="42 logins on profiles" legendClassName="mb-2 font-semibold" groupClassName="gap-3"
                     value={data.mode} onValueChange={(mode) => { if (mode !== data.mode) setAsking(mode as typeof options[number]["mode"]); }}>
        {options.map((o) => (
          <label key={o.mode} className="flex min-h-11 items-start gap-3 rounded-xl border p-3 text-sm has-data-checked:border-primary">
            <Radio value={o.mode} className="mt-0.5" />
            <span><span className="font-medium">{o.label}</span><br /><span className="text-muted-foreground">{o.hint}</span></span>
          </label>
        ))}
      </RadioFieldset>
      </section>
      {asking && <SwitchDialog mode={asking} toRename={data.toRename} onClose={() => setAsking(null)}
        onConfirm={async (reason) => {
          await switchTo.mutateAsync({ mode: asking, reason });
          toast.success(asking === "HIDDEN" ? "42 logins are hidden." : "42 logins show again.");
        }} />}
    </>
  );
}

/** The confirm step, with the reason that goes in the audit log. */
function SwitchDialog({ mode, toRename, onConfirm, onClose }: {
  mode: Mode; toRename: number; onConfirm: (reason: string) => Promise<void>; onClose: () => void;
}) {
  const { data: emails } = useFortyTwoLoginsReach(mode);
  // NT-7: a change that emails many people says so before Save
  const reach = emails === undefined ? "" : emails === 0 ? " Nobody gets an email." : ` This emails ${emails.toLocaleString("en-US")} ${emails === 1 ? "person" : "people"}.`;
  return (
    <ConfirmDialog action="change the setting" open onClose={onClose} withReason
                   // hiding renames people and breaks old profile links: danger; showing them again is harmless
                   tone={mode === "HIDDEN" ? "danger" : "default"}
                   title={mode === "HIDDEN" ? "Hide 42 logins for everyone?" : "Show 42 logins for everyone?"}
                   description={(mode === "HIDDEN"
                     ? `${toRename === 1 ? "1 person whose Clubroom name is their 42 login gets" : `${toRename} people whose Clubroom name is their 42 login get`} one made from their name, like ana.lopes. They can change it. Old profile links like /u/alopes stop working. You can switch back any time.`
                     : "Every 42 login shows on profiles again, and people can't hide theirs. Clubroom names stay.") + reach}
                   confirmLabel={mode === "HIDDEN" ? "Hide 42 logins" : "Show 42 logins"} busyLabel="Switching…"
                   onConfirm={(reason) => onConfirm(reason ?? "")} />
  );
}

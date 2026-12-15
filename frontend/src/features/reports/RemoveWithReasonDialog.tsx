import { type ReactNode, useId, useState } from "react";
import { useCommunityRules } from "@/features/platform";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { Input } from "@/shared/ui/input";
import { RadioFieldset, RadioOption } from "@/shared/ui/radio-group";
import { isolate } from "@/shared/lib/bidi";

/**
 * The rules a removal cites (MO-2), exactly as /rules numbers and names them: its "## 9. No spam, scams or piracy"
 * headings. Until the published rules load (or if they have none), the approved ones (rules-final.md, U-24).
 */
export const RULES = [
  "Be respectful", "Zero tolerance for harassment and hate", "Keep it safe for everyone", "Respect privacy", "Be honest",
  "Be yourself", "Be open, and be online and offline", "Write in English in shared spaces", "No spam, scams or piracy",
] as const;
const OTHER = "other";

export function publishedRules(body: string | undefined): { number: number; name: string }[] {
  const found = [...(body ?? "").matchAll(/^##\s+(\d+)\.\s+(.+?)\s*$/gm)].map((m) => ({ number: Number(m[1]), name: m[2]! }));
  return found.length ? found : RULES.map((name, i) => ({ number: i + 1, name }));
}

export type Removal = { reason: string; note?: string };

/**
 * OM-4, MO-3 (#1185): a removal by a moderator takes a reason, a rule or "Something else" with text, and an optional
 * note. The person is told both, never who removed it (NT-6). Club rules (#1131) join the list later.
 */
export function RemoveWithReasonDialog({ open, onClose, title, description, confirmLabel, action, onConfirm }: {
  open: boolean;
  /** #1348: what failed, in the dialog's error line ("Couldn't remove the post. Try again.") */
  action: string;
  onClose: () => void;
  title: ReactNode;
  description: ReactNode;
  confirmLabel: string;
  onConfirm: (removal: Removal) => Promise<unknown>;
}) {
  const rules = publishedRules(useCommunityRules().data?.body);
  const [rule, setRule] = useState<string | null>(null);
  const [other, setOther] = useState("");
  const [otherMissing, setOtherMissing] = useState(false);
  const [ruleMissing, setRuleMissing] = useState(false);
  const otherId = useId();
  const rulesId = useId();
  const close = () => { setRule(null); setOther(""); setOtherMissing(false); setRuleMissing(false); onClose(); };
  return (
    <ConfirmDialog action={action} open={open} onClose={close} tone="danger" title={title} description={description}
                   changed={rule !== null || other.trim() !== ""}
                   confirmLabel={confirmLabel} busyLabel="Removing…"
                   // F368-1: Remove stays enabled (PT-30); with no rule chosen it says so under the rules and goes to the
                   // first one, and "Something else" left empty says so at its field
                   validate={() => {
                     if (rule === null) {
                       setRuleMissing(true);
                       document.getElementById(rulesId)?.querySelector<HTMLElement>("[role=radio]")?.focus();
                       return false;
                     }
                     if (rule !== OTHER || other.trim()) return true;
                     setOtherMissing(true);
                     document.getElementById(otherId)?.focus();
                     return false;
                   }}
                   reason={{ label: "Note for them (optional)", required: false, placeholder: "Anything they should know" }}
                   onConfirm={(note) => {
                     const cited = rules.find((r) => String(r.number) === rule);
                     const reason = rule === OTHER ? other.trim() : cited ? `Rule ${cited.number}: ${cited.name}` : "";   // sent as written (PT-8: isolate is display only; rtl-ok: sent to the server, PD-1)
                     if (!reason) return Promise.reject(new Error("Choose the rule it broke."));      // validate stops this first
                     return onConfirm({ reason, note: note || undefined }).then(() => { setRule(null); setOther(""); });
                   }}>
      <RadioFieldset legend="Reason" value={rule} onValueChange={(next) => { setRule(next as string); setRuleMissing(false); }}
                     id={rulesId} aria-invalid={ruleMissing || undefined} aria-describedby={ruleMissing ? `${rulesId}-missing` : undefined}
                     groupClassName="[@media(min-height:500px)]:max-h-56 [@media(min-height:500px)]:overflow-y-auto">
        {/* F368-3: on a short screen (a phone sideways) only the dialog scrolls, never a list inside it */}
        {rules.map((r) => <RadioOption key={r.number} value={String(r.number)} label={`${r.number}. ${isolate(r.name)}`} />)}
        <RadioOption value={OTHER} label="Something else" />
      </RadioFieldset>
      {ruleMissing && <p id={`${rulesId}-missing`} role="alert" className="text-sm text-destructive-ink">Choose the rule it broke.</p>}
      {rule === OTHER && <>
        <Input id={otherId} aria-label="The reason" maxLength={120} value={other} placeholder="The reason they'll see"
               aria-invalid={otherMissing || undefined} aria-describedby={otherMissing ? `${otherId}-missing` : undefined}
               onChange={(e) => { setOther(e.target.value); setOtherMissing(false); }} />
        {otherMissing && <p id={`${otherId}-missing`} role="alert" className="text-sm text-destructive-ink">Say what the reason is.</p>}
      </>}
    </ConfirmDialog>
  );
}

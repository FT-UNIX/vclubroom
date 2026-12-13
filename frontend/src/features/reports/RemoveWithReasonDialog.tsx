import { type ReactNode, useState } from "react";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { Input } from "@/shared/ui/input";
import { RadioFieldset, RadioOption } from "@/shared/ui/radio-group";

/** The approved community rules by number and short name (rules-final.md, U-24), the reasons a removal cites (MO-2). */
export const RULES = [
  "Be respectful", "Zero tolerance for harassment and hate", "Keep it safe for everyone", "Respect privacy", "Be honest",
  "Be yourself", "Be open, and be online and offline", "Write in English in shared spaces", "No spam, scams or piracy",
] as const;
const OTHER = "other";

export type Removal = { reason: string; note?: string };

/**
 * OM-4, MO-3 (#1185): a removal by a moderator takes a reason, a rule or "Something else" with text, and an optional
 * note. The person is told both, never who removed it (NT-6). Club rules (#1131) join the list later.
 */
export function RemoveWithReasonDialog({ open, onClose, title, description, confirmLabel, onConfirm }: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description: ReactNode;
  confirmLabel: string;
  onConfirm: (removal: Removal) => Promise<unknown>;
}) {
  const [rule, setRule] = useState<string | null>(null);
  const [other, setOther] = useState("");
  const close = () => { setRule(null); setOther(""); onClose(); };
  return (
    <ConfirmDialog open={open} onClose={close} tone="danger" title={title} description={description}
                   confirmLabel={confirmLabel} busyLabel="Removing…"
                   reason={{ label: "Note for them (optional)", required: false, placeholder: "Anything they should know", hint: "They see the reason and your note, never who removed it." }}
                   onConfirm={(note) => {
                     const reason = rule === OTHER ? other.trim() : rule !== null ? `Rule ${Number(rule) + 1}: ${RULES[Number(rule)]}` : "";
                     if (!reason) return Promise.reject(new Error(rule === OTHER ? "Say what the reason is." : "Choose the rule it broke."));
                     return onConfirm({ reason, note: note || undefined }).then(() => { setRule(null); setOther(""); });
                   }}>
      <RadioFieldset legend="Reason" value={rule} onValueChange={(next) => setRule(next as string)} groupClassName="max-h-56 overflow-y-auto">
        {RULES.map((name, i) => <RadioOption key={name} value={String(i)} label={`${i + 1}. ${name}`} />)}
        <RadioOption value={OTHER} label="Something else" />
      </RadioFieldset>
      {rule === OTHER && <Input aria-label="The reason" maxLength={120} value={other} onChange={(e) => setOther(e.target.value)} placeholder="The reason they'll see" />}
    </ConfirmDialog>
  );
}

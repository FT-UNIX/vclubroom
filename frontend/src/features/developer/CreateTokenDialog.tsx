import { type FormEvent, useEffect, useRef, useState } from "react";
import { Button } from "@/shared/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/shared/ui/dialog";
import { Field, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { type CreatedToken, useCreateToken } from "./api";
import { AREAS, EXPIRY_CHOICES, type ExpiryChoice, expiresAt, lastExpiryDay, TOKEN_FIELD_WORDS } from "./scopes";
import { Checkbox } from "@/shared/ui/checkbox";
import { RadioFieldset, RadioOption } from "@/shared/ui/radio-group";
import { toastError } from "@/shared/ui/toastError";
import { dateNow, lisbonDayAfter } from "@/shared/lib/dates";
import { DateField } from "@/shared/ui/DateField";
import { differs, useDiscardGuard } from "@/shared/ui/discardGuard";

/** A new personal access token (E20-S02): a name, the scopes it may use, and when it stops working. */
/** What the form holds, kept across the 42 round trip of "Confirm it's you" (SD-2b). */
export type TokenForm = { name: string; scopes: string[]; expiry: ExpiryChoice; date: string };

export function CreateTokenDialog({ onClose, onCreated, resumed }: {
  onClose: () => void;
  onCreated: (token: CreatedToken) => void;
  /** Back from confirming with 42: what was typed, and "You're confirmed. Create the token again to finish." */
  resumed?: { values: TokenForm | undefined; note: string } | null;
}) {
  const create = useCreateToken();
  const kept = resumed?.values;
  const [name, setName] = useState(kept?.name ?? "");
  const [scopes, setScopes] = useState<Set<string>>(new Set(kept?.scopes ?? []));
  // #1140: a token kept from before "Never" went (the 42 round trip) starts again at the default
  const [expiry, setExpiry] = useState<ExpiryChoice>(kept?.expiry && EXPIRY_CHOICES.some((c) => c.id === kept.expiry) ? kept.expiry : "30");
  // DF-6 (#1815): choosing "A date" shows its field at the bottom of the scroll area; it scrolls into view above the
  // sticky footer (the dialog's scroll padding), instead of opening under it
  const chose = useRef(false);
  useEffect(() => {
    if (expiry !== "date" || !chose.current) return;
    document.getElementById("token-date")?.scrollIntoView?.({ block: "nearest" });
  }, [expiry]);
  const [date, setDate] = useState(kept?.date ?? "");
  const tomorrow = lisbonDayAfter(dateNow(), 1);                   // PT-28: tomorrow in Lisbon, not the device's
  const latest = lastExpiryDay();
  // #1702 (PT-30): Create token stays pressable; what's missing is said at its field once pressed
  const [tried, setTried] = useState(false);
  const problems = {
    // DT-1 (#1140), DC-1: the words at each field
    name: !name.trim() ? TOKEN_FIELD_WORDS.name : null,
    scopes: scopes.size === 0 ? TOKEN_FIELD_WORDS.scopes : null,
    date: expiry !== "date" ? null : !(date >= tomorrow) ? TOKEN_FIELD_WORDS.dateTooSoon : date > latest ? TOKEN_FIELD_WORDS.dateTooLate : null,
  };
  // PT-33 (#1638): what was filled in isn't dropped without asking
  const [opened] = useState(() => ({ name, scopes: [...scopes].sort(), expiry, date }));
  const guard = useDiscardGuard({ changed: differs({ name, scopes: [...scopes].sort(), expiry, date }, opened),
    line: "This token won't be created.", close: onClose });

  /** Writing an area implies reading it: ticking write ticks read, unticking read unticks write. */
  function toggle(area: string, kind: "read" | "write", on: boolean) {
    const next = new Set(scopes);
    if (on) {
      next.add(`${area}:${kind}`);
      if (kind === "write") next.add(`${area}:read`);
    } else {
      next.delete(`${area}:${kind}`);
      if (kind === "read") next.delete(`${area}:write`);
    }
    setScopes(next);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (create.isPending) return;
    if (problems.name || problems.scopes || problems.date) {
      setTried(true);
      const first = problems.name ? "token-name" : problems.scopes ? "token-scopes" : "token-date";
      document.getElementById(first)?.querySelector<HTMLElement>("button, input")?.focus();
      document.getElementById(first)?.focus();
      return;
    }
    try {
      const form: TokenForm = { name, scopes: [...scopes], expiry, date };
      onCreated(await create.mutateAsync({ name: name.trim(), scopes: [...scopes], expiresAt: expiresAt(expiry, date), form }));
    } catch (error) {
      toastError(error, "create the token");                      // F369-1: silent when "Confirm it's you" is cancelled
    }
  }

  return (
    <>
    <Dialog open onOpenChange={guard.onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>New token</DialogTitle>
          <DialogDescription>It acts as you, only within the scopes you tick, and never as an admin.</DialogDescription>
        </DialogHeader>
        {/* DF-1: our own words at the field ("Pick a date within a year."), never the browser's bubble on the hidden picker */}
        <form noValidate onSubmit={(e) => void submit(e)} className="space-y-4">
          {resumed && <p role="status" className="text-sm">{resumed.note}</p>}
          <Field>
            <FieldLabel htmlFor="token-name">Name</FieldLabel>
            <Input id="token-name" maxLength={80} value={name} placeholder="What uses it, like My Discord bot"
                   aria-invalid={(tried && !!problems.name) || undefined} aria-describedby={tried && problems.name ? "token-name-error" : undefined}
                   onChange={(e) => setName(e.target.value)} />
            {tried && problems.name && <p id="token-name-error" className="text-xs font-medium text-destructive-ink">{problems.name}</p>}
          </Field>
          <fieldset id="token-scopes" className="space-y-2" aria-describedby={tried && problems.scopes ? "token-scopes-error" : undefined}>
            <legend className="text-sm font-medium">Scopes</legend>
            {tried && problems.scopes && <p id="token-scopes-error" className="text-xs font-medium text-destructive-ink">{problems.scopes}</p>}
            {/* DF-2c (#1815): a fixed layout, so at 200% the areas' descriptions wrap instead of widening the dialog past
                its edges (465 px in a 326 px dialog, its calendar button out of reach) */}
            <table className="w-full table-fixed text-sm">
              {/* 15-1 (#1815 review): Read and Write a quarter each, never a fixed width (5.5rem was 176 px at 200%, 352 px in
                  a 326 px dialog), so the area keeps half the row at any size */}
              <colgroup><col /><col className="w-1/4" /><col className="w-1/4" /></colgroup>
              <thead className="sr-only"><tr><th>Area</th><th>Read</th><th>Write</th></tr></thead>
              <tbody>
                {AREAS.map((area) => (
                  <tr key={area.id} className="border-t">
                    <td className="py-1.5 pr-2 break-words">
                      <span className="font-medium">{area.label}</span>
                      {/* #1026: what each scope allows, in the consent screen's and the API docs' words */}
                      <span className="block text-xs text-muted-foreground">Read: {area.read}.</span>
                      <span className="block text-xs text-muted-foreground">Write: {area.write}.</span>
                    </td>
                    {(["read", "write"] as const).map((kind) => (
                      <td key={kind} className="px-2 py-1.5">
                        <label className="flex min-w-0 flex-wrap items-center gap-1.5">   {/* 15-1: wraps under its box when narrow */}
                          <Checkbox aria-label={`${area.label}: ${kind}`} checked={scopes.has(`${area.id}:${kind}`)}
 onCheckedChange={(checked) => toggle(area.id, kind, checked)} />
                          {kind === "read" ? "Read" : "Write"}
                        </label>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </fieldset>
          <div className="space-y-2">
            <RadioFieldset legend="Expires" groupClassName="flex flex-wrap gap-x-4 gap-y-0" value={expiry}
                           onValueChange={(next) => { chose.current = true; setExpiry(next as typeof expiry); }}>
              {EXPIRY_CHOICES.map((choice) => <RadioOption key={choice.id} value={choice.id} label={choice.label} />)}
            </RadioFieldset>
            {expiry === "date" && (
              <>
                {/* R8C-7: day first and Lisbon's; what's wrong is said once pressed (#1702), below */}
                <DateField id="token-date" aria-label="Expiry date" calendarLabel="Choose the expiry date on a calendar" min={tomorrow} max={latest} value={date}
                           className="w-full max-w-56 min-w-0"
                           invalid={(tried && !!problems.date) || undefined} aria-describedby={tried && problems.date ? "token-date-error" : undefined}
                           onChange={setDate} />
                {tried && problems.date && <p id="token-date-error" className="text-xs font-medium text-destructive-ink">{problems.date}</p>}
              </>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={guard.requestClose}>Cancel</Button>
            <Button type="submit" busy={create.isPending}>Create token</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
    {guard.confirm}
    </>
  );
}

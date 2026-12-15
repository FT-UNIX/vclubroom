import { type Ref } from "react";
import { Link } from "@/shared/navigation";
import { Button } from "@/shared/ui/button";
import { Field, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";

/** A recovery code without its dash: ten letters and digits (RecoveryCode.newCode on the server). */
export const RECOVERY_CODE_LENGTH = 10;

/** Ready to send: six digits from the app, or a whole recovery code. */
export function codeReady(value: string, recovery: boolean): boolean {
  const compact = value.replace(/[\s-]/g, "");
  return recovery ? compact.length === RECOVERY_CODE_LENGTH : /^\d{6}$/.test(compact);
}

/** What the button says when pressed early (PW-C): it stays enabled, with a reason, rather than greyed out. */
export function notReadyWords(recovery: boolean): string {
  return recovery ? "Enter the whole recovery code: 10 letters and digits." : "Enter all 6 digits.";
}

/**
 * PW-C (#1147): one two-factor code field for signing in and Settings › Account and security. The everyday case gets the number
 * keypad and the phone's one-time-code suggestion; "Use a recovery code instead" swaps to a text field without
 * autocorrect. A problem shows under the field, which stays filled (select it to retype).
 */
export function CodeField({ id, label, recoveryLabel = "Recovery code", value, onChange, recovery, onRecovery, error, autoFocus, inputRef, lostTo = "/cant-log-in" }: {
  id: string;
  label: string;
  recoveryLabel?: string;
  value: string;
  onChange: (value: string) => void;
  recovery: boolean;
  onRecovery: (recovery: boolean) => void;
  error?: string | null;
  autoFocus?: boolean;
  inputRef?: Ref<HTMLInputElement>;
  /** Where "Lost your phone and codes?" goes: logging in passes the Can't log in reason (SR-1b, ?what=LOST_2FA). */
  lostTo?: string;
}) {
  return (
    <Field data-invalid={!!error}>
      <FieldLabel htmlFor={id}>{recovery ? recoveryLabel : label}</FieldLabel>
      <Input id={id} key={recovery ? "recovery" : "code"} ref={inputRef} autoFocus={autoFocus} value={value}
             // FM-5 (#1355): no maxLength on the code, so a pasted " 123 456 " isn't cut before its spaces go
             onChange={(event) => onChange(recovery ? event.target.value : event.target.value.replace(/\s/g, ""))}
             aria-invalid={!!error || undefined} aria-describedby={error ? `${id}-error` : undefined}
             {...(recovery
               ? { inputMode: "text" as const, autoComplete: "off", autoCapitalize: "none", autoCorrect: "off", spellCheck: false, maxLength: 32 }
               : { inputMode: "numeric" as const, autoComplete: "one-time-code" })} />
      {error && <p id={`${id}-error`} role="alert" className="text-sm font-medium text-destructive-ink">{error}</p>}
      <div className="flex flex-wrap justify-between gap-x-4 text-sm">
        {/* LT-3 (#1684): at large text the words wrap inside the card instead of running off it */}
        <Button type="button" variant="link" className="h-auto min-h-11 max-w-full min-w-0 shrink justify-start px-0 pointer-coarse:px-0 text-left whitespace-normal" onClick={() => onRecovery(!recovery)}>
          {recovery ? "Use a code from the app" : "Use a recovery code instead"}
        </Button>
        <Link to={lostTo} className="inline-flex min-h-11 items-center text-muted-foreground underline-offset-4 hover:underline">
          Lost your phone and codes?
        </Link>
      </div>
    </Field>
  );
}

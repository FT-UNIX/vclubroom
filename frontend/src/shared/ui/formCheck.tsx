import { CircleAlertIcon } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { cn } from "@/shared/lib/utils";

/**
 * PT-30 (#1384, inventory 6) for forms without react-hook-form: the submit stays enabled; pressing it with something
 * wrong shows each problem under its field and moves focus to the first. From then on the errors follow the fields
 * live, so each goes as it's fixed; before the first press nothing is red.
 */

/** PT-30's one wording per check. */
export const FILL_IN = "Fill this in.";
export const PASSWORDS_DIFFER = "The passwords don't match.";
export const LINK_SCHEME = "Use a link that starts with http:// or https://.";
export const atLeast = (n: number) => `Use at least ${n} characters.`;

/** After a submit that found problems: focus the first field marked aria-invalid, once React has drawn the errors. */
export function focusFirstInvalid(form: HTMLElement | null | undefined) {
  setTimeout(() => form?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0);
}

/**
 * `check` returns the problem per field (undefined when it's fine). `submit()` is true when there are none; otherwise
 * it shows them and focuses the first. `errors` is empty until the first press. Put `ref` on the form.
 */
export function useFormCheck<K extends string>(check: () => Partial<Record<K, string | undefined>>) {
  const ref = useRef<HTMLFormElement>(null);
  const [shown, setShown] = useState(false);
  const all = check();
  const errors: Partial<Record<K, string>> = shown ? Object.fromEntries(Object.entries(all).filter(([, v]) => v)) as never : {};
  return {
    ref,
    errors,
    submit(): boolean {
      setShown(true);
      if (Object.values(all).some(Boolean)) { focusFirstInvalid(ref.current); return false; }
      return true;
    },
    /** After a successful save: back to no errors until the next press. */
    reset: () => setShown(false),
  };
}

/** The props a field takes for its message: aria-invalid, and described by the message (hint or error). */
export const invalidProps = (id: string, error?: string, hasHint = false) => ({
  "aria-invalid": error ? (true as const) : undefined,
  "aria-describedby": error || hasHint ? `${id}-message` : undefined,
});

/**
 * Under a field: its hint, muted, from the start ("At least 10 characters."); the error instead, red with an icon,
 * once a press found one (PT-30: hints before errors).
 */
export function FieldMessage({ id, error, hint, className }: { id: string; error?: string; hint?: ReactNode; className?: string }) {
  if (error) {
    return (
      <p id={`${id}-message`} className={cn("flex items-start gap-1 text-xs text-destructive-ink", className)}>
        <CircleAlertIcon aria-hidden="true" className="mt-px size-3.5 shrink-0" />{error}
      </p>
    );
  }
  return hint ? <p id={`${id}-message`} className={cn("text-xs text-muted-foreground", className)}>{hint}</p> : null;
}

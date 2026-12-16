import { useRef, useState } from "react";

export const MIN_PASSWORD = 10;
export const TOO_SHORT = `Use at least ${MIN_PASSWORD} characters.`;
export const MISMATCH = "The passwords don't match.";      // IV6-2 (#1384): one line
/** F1384-1: the second one left empty says so, not that they differ. */
export const FILL_IN = "Fill this in.";

/**
 * F369-13 (#479's rule) for every form that sets a new password typed twice: the button stays enabled, and on submit
 * what's wrong is said under its field, which gets focus. A mismatch also shows as soon as the second one differs.
 * Change password (PasswordForm) does the same with its server line for the new password.
 */
export function useNewPassword(ids: { next: string; again: string }) {
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [short, setShort] = useState(false);              // submitted under the minimum
  const [tried, setTried] = useState(false);              // submitted with the two different
  const [server, setServer] = useState<string | null>(null);   // SR-3 (#1800): the server's line for the new password
  const nextRef = useRef<HTMLInputElement>(null);
  const againRef = useRef<HTMLInputElement>(null);
  const tooShort = short && next.length < MIN_PASSWORD;
  const nextLine = tooShort ? TOO_SHORT : server;
  const mismatch = (tried || again.length > 0) && again !== next;
  const againLine = !mismatch ? null : again === "" ? FILL_IN : MISMATCH;
  const errorId = (id: string) => `${id}-error`;

  return {
    next,
    /** On submit: true when both are fine, else says why at the field and focuses it. */
    check(): boolean {
      if (next.length < MIN_PASSWORD) { setShort(true); nextRef.current?.focus(); return false; }
      if (next !== again) { setTried(true); againRef.current?.focus(); return false; }
      return true;
    },
    clear() { setNext(""); setAgain(""); setShort(false); setTried(false); setServer(null); },
    /** A server failure that names the new password ("Use a shorter password…"): said under it, which gets focus. */
    fail(line: string) { setServer(line); nextRef.current?.focus(); },
    nextInput: {
      id: ids.next, ref: nextRef, type: "password", autoComplete: "new-password", value: next,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => { setNext(event.target.value); setServer(null); },
      "aria-invalid": !!nextLine || undefined, "aria-describedby": nextLine ? errorId(ids.next) : undefined,
    },
    againInput: {
      id: ids.again, ref: againRef, type: "password", autoComplete: "new-password", value: again,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => setAgain(event.target.value),
      "aria-invalid": mismatch || undefined, "aria-describedby": mismatch ? errorId(ids.again) : undefined,
    },
    nextError: nextLine ? <FieldError id={errorId(ids.next)}>{nextLine}</FieldError> : null,
    againError: againLine ? <FieldError id={errorId(ids.again)}>{againLine}</FieldError> : null,
  };
}

export function FieldError({ id, children }: { id: string; children: React.ReactNode }) {
  return <p id={id} className="text-xs font-medium text-destructive-ink">{children}</p>;
}

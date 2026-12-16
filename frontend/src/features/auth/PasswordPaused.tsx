import { ApiError, passwordPausedMinutes } from "@/shared/api/errors";
import { Link } from "@/shared/navigation";

/**
 * PASSWORD_PAUSED (#1331): under the password field, never a toast. "Too many tries. Wait 10 minutes and try again, or
 * reset your password.", the last words linking to the reset page.
 */
export function PasswordPaused({ minutes, id }: { minutes: number; id?: string }) {
  return (
    <p id={id} role="alert" className="text-sm text-destructive-ink">
      Too many tries. Wait {minutes === 1 ? "1 minute" : `${minutes} minutes`} and try again, or{" "}
      <Link to="/forgot-password" className="text-link underline underline-offset-4">reset your password</Link>.
    </p>
  );
}

/** The password change answers WRONG_PASSWORD; confirming with a password (login methods, two-factor) PASSWORD_WRONG. */
const WRONG = new Set(["WRONG_PASSWORD", "PASSWORD_WRONG"]);

/** Whether a failure is about the password typed, so it shows under the field (PasswordLine) and not as a toast. */
export function aboutThePassword(error: unknown): boolean {
  return passwordPausedMinutes(error) !== null || (error instanceof ApiError && WRONG.has(error.code ?? ""));
}

/**
 * The line under a password field (#404, SD-2b): "Enter your password." for an empty submit (never sent), "That's not
 * your password." for a wrong one, or how long a paused one waits. Nothing otherwise. Give the field
 * aria-describedby={id} while it shows.
 */
export function PasswordLine({ id, empty, error, current = false }: {
  id: string; empty: boolean; error: unknown;
  /** SR-5 (#1800, failure-copy.md:167): Change password's field asks for the current one, and says so. */
  current?: boolean;
}) {
  const paused = passwordPausedMinutes(error);
  if (empty) return <p id={id} role="alert" className="text-sm text-destructive-ink">Enter your password.</p>;
  if (paused !== null) return <PasswordPaused id={id} minutes={paused} />;
  if (aboutThePassword(error)) {
    return <p id={id} role="alert" className="text-sm text-destructive-ink">{current ? "That's not your current password." : "That's not your password."}</p>;
  }
  return null;
}

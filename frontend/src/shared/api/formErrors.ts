import type { FieldPath, FieldValues, UseFormReturn } from "react-hook-form";
import { errorsOnFields, failureLine } from "./errors";

/**
 * #1146 (FC2-4, WA-1): a react-hook-form form shows a failure where it belongs: each field's own error under it
 * (aria-invalid, the first one focused), anything else at the form's root in failureText's words for `action`
 * ("save the event" → "Couldn't save the event. Try again."). `root` overrides the root's words.
 */
export function showServerErrors<T extends FieldValues>(form: Pick<UseFormReturn<T>, "setError">, error: unknown, action: string,
                                                        { codes = {}, root }: { codes?: Partial<Record<string, FieldPath<T>>>; root?: string } = {}) {
  const fields = Object.entries(errorsOnFields(error, action, codes)) as [FieldPath<T>, string][];
  fields.forEach(([field, message], i) => form.setError(field, { type: "server", message }, { shouldFocus: i === 0 }));
  if (fields.length === 0) form.setError("root", { type: "server", message: root ?? failureLine(error, action) });
}

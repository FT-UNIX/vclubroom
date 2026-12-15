import { useState } from "react";
import { ApiError, failureText } from "@/shared/api/errors";

/** A field's failure in the form's own words: left empty, too long, or not the right form (an email) (TF-1). */
export type FieldWords = { required?: string; tooLong?: string; invalid?: string };

/**
 * #1704 (TF-1 follow-up, PT-30): a form that isn't react-hook-form shows the server's field errors at its inputs, in its
 * own words, never the server's ("size must be between 1 and 40"). `words` names the fields the form has and what to
 * say; `codes` are refusals that belong to a field (GROUP_NAME_TAKEN → name), with their words; `ids` are the inputs, so
 * the first one with an error gets focus.
 *
 * show(error) answers true when the failure was shown at the fields; false means it belongs elsewhere (toastError).
 * A field's error stays until `clear(field)` (the person changes it) or the next show.
 */
export function useFieldFailures<F extends string>({ words, codes = {}, ids = {} }: {
  words: Record<F, FieldWords>;
  codes?: Partial<Record<string, [NoInfer<F>, string]>>;
  ids?: Partial<Record<NoInfer<F>, string>>;
}) {
  const [errors, setErrors] = useState<Partial<Record<F, string>>>({});
  const show = (error: unknown): boolean => {
    const found = fieldFailures(error, words, codes);
    const fields = Object.keys(found) as F[];
    if (fields.length === 0) return false;
    setErrors(found);
    const first = fields.map((field) => ids[field]).find(Boolean);
    if (first && typeof window !== "undefined") requestAnimationFrame(() => document.getElementById(first)?.focus());
    return true;
  };
  const clear = (field: F) => setErrors((now) => (now[field] ? { ...now, [field]: undefined } : now));
  return { errors, show, clear };
}

/** The failure's errors on these fields, in their words (pure, for tests and react-hook-form-free callers). */
export function fieldFailures<F extends string>(error: unknown, words: Record<F, FieldWords>,
                                                codes: Partial<Record<string, [NoInfer<F>, string]>> = {}): Partial<Record<F, string>> {
  const found: Partial<Record<F, string>> = {};
  const byCode = error instanceof ApiError && error.code ? codes[error.code] : undefined;
  if (byCode) { found[byCode[0]] = byCode[1]; return found; }
  for (const { field, message } of failureText(error, { action: "save" }).fields ?? []) {
    if (!(field in words) || found[field as F]) continue;
    const said = words[field as F];
    const line = /blank|empty|null|required|missing/i.test(message) ? said.required
      : /size|long|length|between|at most|max/i.test(message) ? said.tooLong
      : said.invalid ?? said.tooLong;
    if (line) found[field as F] = line;
  }
  return found;
}

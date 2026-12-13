import { type FormEvent, useRef, useState } from "react";
import type { ErrorOption, FieldPath } from "react-hook-form";
import type { ClubFormValues } from "./clubForm";

type Name = keyof ClubFormValues;
type Errors = Partial<Record<Name | "root", { message?: string }>>;

/**
 * Club settings › Profile's form state, without react-hook-form (size budget): that library is 13.7 KB of the route's
 * first visit, more than the headroom every shell change needs. The same behaviour the form had with it: checked
 * when a field is left, then as it's typed in (mode "onTouched"); everything checked on Save, the first field in
 * error focused; the club's values taken again when they change (a save, another manager's). The checks (zod) still
 * load the first time they run (#744). `setError` takes react-hook-form's arguments, so showServerErrors works with it.
 */
export function useClubProfileForm(initial: ClubFormValues) {
  const [values, setValues] = useState(initial);
  const [from, setFrom] = useState(initial);
  const [errors, setErrors] = useState<Errors>({});
  const [touched, setTouched] = useState<ReadonlySet<Name>>(new Set());
  const [isSubmitting, setSubmitting] = useState(false);
  const busy = useRef(false);                                      // a second Save while the first still checks
  if (JSON.stringify(from) !== JSON.stringify(initial)) {         // the club changed: its values, as react-hook-form's `values`
    setFrom(initial);
    setValues(initial);
    setErrors({});
    setTouched(new Set());
  }

  async function check(next: ClubFormValues, fields: ReadonlySet<Name>) {
    const found = await problems(next);
    setErrors((was) => {
      const kept: Errors = { root: was.root };
      for (const field of fields) if (found[field]) kept[field] = { message: found[field] };
      return kept;
    });
    return found;
  }

  function register(name: Name) {
    return {
      name,
      value: values[name],
      onChange: (event: { target: { value: string } }) => {
        const next = { ...values, [name]: event.target.value };
        setValues(next);
        if (touched.has(name)) void check(next, touched);
      },
      onBlur: () => {
        const now = new Set(touched).add(name);
        setTouched(now);
        void check(values, now);
      },
    };
  }

  const setValue = (name: Name, value: string) => register(name).onChange({ target: { value } });

  function setError(name: FieldPath<ClubFormValues> | "root" | `root.${string}`, error: ErrorOption, options?: { shouldFocus?: boolean }) {
    const key = (name.startsWith("root") ? "root" : name) as Name | "root";
    setErrors((was) => ({ ...was, [key]: { message: error.message } }));
    if (options?.shouldFocus && key !== "root") document.getElementById(key)?.focus();
  }

  function handleSubmit(onValid: (values: ClubFormValues) => Promise<void> | void) {
    return async (event?: FormEvent) => {
      event?.preventDefault();
      // at once, not after the checks: the first Save's checks wait for zod to load, and a second press then would
      // save twice. "Saving…" shows while it checks, as with react-hook-form.
      if (busy.current) return;
      busy.current = true;
      setSubmitting(true);
      try {
        const all = new Set(Object.keys(values) as Name[]);
        setTouched(all);
        setErrors((was) => ({ ...was, root: undefined }));
        const found = await check(values, all);
        const first = (Object.keys(values) as Name[]).find((field) => found[field]);
        if (first) { document.getElementById(first)?.focus(); return; }
        await onValid(values);
      } finally {
        busy.current = false;
        setSubmitting(false);
      }
    };
  }

  return { values, errors, isSubmitting, register, setValue, setError, handleSubmit, watch: (name: Name) => values[name] };
}

/** The first message per field from the club form's checks, loaded on first use. */
async function problems(values: ClubFormValues): Promise<Partial<Record<Name, string>>> {
  const { clubFormSchema } = await import("./clubFormSchema");
  const result = clubFormSchema.safeParse(values);
  const found: Partial<Record<Name, string>> = {};
  if (!result.success) for (const issue of result.error.issues) {
    const field = issue.path[0] as Name;
    found[field] ??= issue.message;
  }
  return found;
}

import { PlusIcon, XIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { ApiError } from "@/shared/api/errors";
import { Button } from "@/shared/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { RadioFieldset, RadioOption } from "@/shared/ui/radio-group";
import { Textarea } from "@/shared/ui/textarea";
import { useCreateGoal } from "./api";
import { clubToday } from "./endsOn";
import { TemplatePicker } from "./TemplatePicker";
import { failureLine } from "@/shared/api/errors";
import { toastError } from "@/shared/ui/toastError";
import { CharacterCount, overLimitError, textLength } from "@/shared/ui/CharacterCount";
import { END_DATE_KNOWN } from "./failures";

type Ends = "NONE" | "7" | "30" | "100" | "DATE";
type Errors = { title?: string; description?: string; items?: string; endsOn?: string };

/**
 * Managers start a goal (E36-S01): milestones (with due dates), a checklist or a challenge, personal or shared progress;
 * or start from a template that fills the form (E36-S03). OJ-2 (#1392): visible labels and legends, focus follows added
 * and removed items, and Start goal is never disabled: what's missing is said under its field. GO-2 (#1375): when it ends.
 */
export function NewGoalForm({ clubId, onDone }: { clubId: string; onDone: () => void }) {
  const create = useCreateGoal(clubId);
  const id = useId();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [kind, setKind] = useState<"MILESTONES" | "CHECKLIST" | "CHALLENGE">("MILESTONES");
  const [cadence, setCadence] = useState<"DAILY" | "WEEKLY">("DAILY");
  const [progress, setProgress] = useState<"PERSONAL" | "SHARED">("PERSONAL");
  const [items, setItems] = useState([{ key: 0, title: "", dueOn: "" }]);
  const [ends, setEnds] = useState<Ends>("NONE");
  const [endsOn, setEndsOn] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const nextKey = useRef(1);
  const [focusItem, setFocusItem] = useState<number | "add" | null>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const challenge = kind === "CHALLENGE";
  const today = clubToday();
  const itemWord = kind === "MILESTONES" ? "milestone" : "item";

  // AX-2: after adding or removing an item, focus goes to the item meant (or to Add when none is left to go to)
  useEffect(() => {
    if (focusItem === null) return;
    if (focusItem === "add") addRef.current?.focus();
    else document.getElementById(`${id}-item-${focusItem}`)?.focus();
    setFocusItem(null);
  }, [focusItem, id]);

  // a length is for challenges; another kind keeps "No end date" or "On a date"
  useEffect(() => { if (!challenge && ends !== "NONE" && ends !== "DATE") setEnds("NONE"); }, [challenge, ends]);

  const check = (): Errors => {
    const found: Errors = {};
    if (!title.trim()) found.title = "Give it a title.";
    if (textLength(description) > 1000) found.description = overLimitError(textLength(description), 1000) ?? undefined;   // FM-1
    if (!challenge && !items.some((i) => i.title.trim())) found.items = `Add at least one ${itemWord}.`;
    if (ends === "DATE" && (!endsOn || endsOn < today)) found.endsOn = "Pick an end date from today on.";
    return found;
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const found = check();
    setErrors(found);
    const first = found.title ? `${id}-title` : found.description ? `${id}-description` : found.items ? `${id}-item-${items[0]?.key}` : found.endsOn ? `${id}-ends-on` : null;
    if (first) { document.getElementById(first)?.focus(); return; }
    create.mutate({
      title, description, kind, progress: challenge ? "PERSONAL" : progress, ...(challenge ? { cadence } : {}),
      items: challenge ? [] : items.filter((i) => i.title.trim()).map((i) => ({ title: i.title, ...(i.dueOn ? { dueOn: i.dueOn } : {}) })),
      ...(ends === "DATE" ? { endsOn } : ends !== "NONE" ? { lengthDays: Number(ends) } : {}),
    }, {
      onSuccess: () => { toast.success("Goal started."); onDone(); },
      onError: (err) => {
        const code = err instanceof ApiError ? err.problem?.code : undefined;
        if (code === "GOAL_END_DATE" || code === "GOAL_LENGTH_INVALID") {            // under the field (GO-2)
          setErrors({ endsOn: failureLine(err, "start the goal", END_DATE_KNOWN) });
          const target = ends === "DATE" ? document.getElementById(`${id}-ends-on`)
            : document.getElementById(`${id}-ends`)?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]');
          target?.focus();
        } else toastError(err, "start the goal");                                         // GF-3
      },
    });
  };

  const removeItem = (index: number) => {
    const after = items[index + 1] ?? items[index - 1];
    setItems((list) => list.filter((_, j) => j !== index));
    setFocusItem(after ? after.key : "add");
  };

  return (
    <form noValidate className="space-y-4 rounded-xl border p-4" onSubmit={submit}>
      <TemplatePicker onFill={(fill) => {
        setTitle(fill.title);
        setDescription(fill.description);
        setKind(fill.kind);
        setProgress(fill.progress);
        if (fill.cadence) setCadence(fill.cadence);
        setItems((fill.items.length ? fill.items : [{ title: "", dueOn: "" }]).map((i) => ({ ...i, key: nextKey.current++ })));
        setEnds(fill.lengthDays ? String(fill.lengthDays) as Ends : "NONE");
        setErrors({});
      }} />
      <Field data-invalid={!!errors.title}>
        <FieldLabel htmlFor={`${id}-title`}>Title</FieldLabel>
        <Input id={`${id}-title`} placeholder="Read Dune together" maxLength={120} value={title} aria-invalid={!!errors.title}
               onChange={(e) => { setTitle(e.target.value); if (errors.title) setErrors((x) => ({ ...x, title: undefined })); }} />
        <FieldError errors={[errors.title ? { message: errors.title } : undefined]} />
      </Field>
      <Field data-invalid={!!errors.description}>
        <FieldLabel htmlFor={`${id}-description`}>Description</FieldLabel>
        {/* FM-1: the counter says how much is left; over the limit is said under it on Start goal */}
        <Textarea id={`${id}-description`} placeholder="What is it, and why? (optional)" rows={2}
                  value={description} aria-invalid={!!errors.description || undefined}
                  aria-describedby={`${id}-description-count${errors.description ? ` ${id}-description-error` : ""}`}
                  onChange={(e) => { setDescription(e.target.value); if (errors.description) setErrors((x) => ({ ...x, description: undefined })); }} />
        <CharacterCount id={`${id}-description-count`} length={textLength(description)} limit={1000} className="block" />
        {errors.description && <span id={`${id}-description-error`} className="text-xs font-medium text-destructive-ink">{errors.description}</span>}
      </Field>
      <div className="flex flex-wrap gap-x-8 gap-y-3">
        <RadioFieldset legend="Kind" groupClassName="flex flex-wrap gap-x-3 gap-y-0" value={kind} onValueChange={(k) => setKind(k as typeof kind)}>
          {(["MILESTONES", "CHECKLIST", "CHALLENGE"] as const).map((k) => (
            <RadioOption key={k} value={k} label={k === "MILESTONES" ? "Milestones" : k === "CHECKLIST" ? "Checklist" : "Challenge"} />
          ))}
        </RadioFieldset>
        {challenge ? (
          <RadioFieldset legend="How often" groupClassName="flex flex-wrap gap-x-3 gap-y-0" value={cadence} onValueChange={(c) => setCadence(c as typeof cadence)}>
            {(["DAILY", "WEEKLY"] as const).map((c) => <RadioOption key={c} value={c} label={c === "DAILY" ? "Every day" : "Every week"} />)}
          </RadioFieldset>
        ) : (
          <RadioFieldset legend="Progress" groupClassName="flex flex-wrap gap-x-3 gap-y-0" value={progress} onValueChange={(p) => setProgress(p as typeof progress)}>
            {(["PERSONAL", "SHARED"] as const).map((p) => <RadioOption key={p} value={p} label={p === "PERSONAL" ? "Each member's own" : "Shared by the club"} />)}
          </RadioFieldset>
        )}
      </div>
      {challenge ? <p className="text-xs text-muted-foreground">Members check in once a {cadence === "DAILY" ? "day" : "week"}; days end at 04:00</p> : (
        <fieldset className="space-y-3" aria-describedby={errors.items ? `${id}-items-error` : undefined}>
          <legend className="text-sm font-medium">{kind === "MILESTONES" ? "Milestones" : "Items"}</legend>
          {items.map((item, i) => (
            // GO-7: the due date goes under the title below 480 px
            <div key={item.key} className="flex flex-col gap-2 min-[30rem]:flex-row min-[30rem]:items-end">
              <div className="min-w-0 flex-1 space-y-1">
                <label htmlFor={`${id}-item-${item.key}`} className="text-xs text-muted-foreground">{kind === "MILESTONES" ? "Milestone" : "Item"} {i + 1}</label>
                <Input id={`${id}-item-${item.key}`} placeholder={kind === "MILESTONES" ? "Chapters 1-5" : "Book the room"} maxLength={160}
                       value={item.title} aria-invalid={i === 0 && !!errors.items}
                       onChange={(e) => {
                         setItems((list) => list.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)));
                         if (errors.items) setErrors((x) => ({ ...x, items: undefined }));
                       }} />
              </div>
              <div className="flex items-end gap-2">
                <div className="space-y-1">
                  <label htmlFor={`${id}-due-${item.key}`} className="text-xs text-muted-foreground">
                    <span className="sr-only">{kind === "MILESTONES" ? "Milestone" : "Item"} {i + 1} </span>Due
                  </label>
                  <Input type="date" id={`${id}-due-${item.key}`} className="w-40" value={item.dueOn}
                         aria-describedby={item.dueOn && item.dueOn < today ? `${id}-past-${item.key}` : undefined}
                         onChange={(e) => setItems((list) => list.map((x, j) => (j === i ? { ...x, dueOn: e.target.value } : x)))} />
                </div>
                {items.length > 1 && (
                  <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${itemWord} ${i + 1}`} onClick={() => removeItem(i)}>
                    <XIcon aria-hidden="true" />
                  </Button>
                )}
              </div>
              {item.dueOn && item.dueOn < today && (
                <p id={`${id}-past-${item.key}`} className="basis-full text-xs text-muted-foreground">This date has passed.</p>
              )}
            </div>
          ))}
          {errors.items && <p id={`${id}-items-error`} className="text-sm text-destructive">{errors.items}</p>}
          <Button ref={addRef} type="button" variant="outline" size="sm" onClick={() => {
            const key = nextKey.current++;
            setItems((list) => [...list, { key, title: "", dueOn: "" }]);
            setFocusItem(key);
          }}>
            <PlusIcon aria-hidden="true" /> Add {kind === "MILESTONES" ? "a milestone" : "an item"}
          </Button>
        </fieldset>
      )}
      <EndsFields id={id} challenge={challenge} ends={ends} endsOn={endsOn} today={today} error={errors.endsOn}
                  onEnds={(v) => { setEnds(v); setErrors((x) => ({ ...x, endsOn: undefined })); }}
                  onEndsOn={(v) => { setEndsOn(v); setErrors((x) => ({ ...x, endsOn: undefined })); }} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onDone}>Cancel</Button>
        <Button type="submit" aria-disabled={create.isPending || undefined}>{create.isPending ? "Starting…" : "Start goal"}</Button>
      </div>
    </form>
  );
}

/** GO-2 (#1375): "When it ends", the same group on a new goal and when a running goal's end changes. */
export function EndsFields({ id, challenge, ends, endsOn, today, error, onEnds, onEndsOn }: {
  id: string; challenge: boolean; ends: Ends; endsOn: string; today: string; error?: string;
  onEnds: (ends: Ends) => void; onEndsOn: (day: string) => void;
}) {
  return (
    <Field data-invalid={!!error}>
      <RadioFieldset id={`${id}-ends`} legend="When it ends" groupClassName="grid gap-0" value={ends} onValueChange={(v) => onEnds(v as Ends)}>
        <RadioOption value="NONE" label="No end date" />
        {challenge && (["7", "30", "100"] as const).map((d) => <RadioOption key={d} value={d} label={`After ${d} days`} />)}
        <RadioOption value="DATE" label="On a date" />
      </RadioFieldset>
      {ends === "DATE" && (
        <Input type="date" id={`${id}-ends-on`} aria-label="End date" className="w-44" min={today} value={endsOn} aria-invalid={!!error}
               aria-describedby={`${id}-ends-hint`} onChange={(e) => onEndsOn(e.target.value)} />
      )}
      <FieldDescription id={`${id}-ends-hint`}>It ends at the end of that day. Nobody can check in after it.</FieldDescription>
      <FieldError errors={[error ? { message: error } : undefined]} />
    </Field>
  );
}

export type { Ends };

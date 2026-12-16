import { PlusIcon, XIcon } from "lucide-react";
import { differs, useDiscardGuard } from "@/shared/ui/discardGuard";
import { useLeaveConfirm } from "@/shared/ui/LeaveConfirm";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { Field, FieldError, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { RadioFieldset, RadioOption } from "@/shared/ui/radio-group";
import { Textarea } from "@/shared/ui/textarea";
import { useCreateGoal } from "./api";
import { clubToday } from "./endsOn";
import { TemplatePicker } from "./TemplatePicker";
import { toastError } from "@/shared/ui/toastError";
import { DateField } from "@/shared/ui/DateField";
import { CharacterCount, overLimitError, textLength } from "@/shared/ui/CharacterCount";
type Errors = { title?: string; description?: string; items?: string };

/**
 * Managers start a goal (E36-S01): milestones (with due dates), a checklist or a challenge, personal or shared progress;
 * or start from a template that fills the form (E36-S03). OJ-2 (#1392): visible labels and legends, focus follows added
 * and removed items, and Start goal is never disabled: what's missing is said under its field.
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
  const [errors, setErrors] = useState<Errors>({});
  const nextKey = useRef(1);
  const [focusItem, setFocusItem] = useState<number | "add" | null>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const challenge = kind === "CHALLENGE";
  const today = clubToday();
  const itemWord = kind === "MILESTONES" ? "milestone" : "item";
  // IV17-2/3 (#1385, PT-33): a goal half written isn't dropped by Cancel or by leaving the page without asking
  // #1385: Progress and How often count too
  const changed = differs({ title, description, kind, cadence, progress, items: items.map((i) => [i.title, i.dueOn]) },
    { title: "", description: "", kind: "MILESTONES", cadence: "DAILY", progress: "PERSONAL", items: [["", ""]] });
  // GO-7 (PT-33's words for a goal): "Discard this goal?" with Keep editing and Discard
  const guard = useDiscardGuard({ changed, title: "Discard this goal?", line: "The goal won't be started.", close: onDone });
  const leave = useLeaveConfirm(() => changed && !create.isPending, "The goal won't be started.",
    { title: "Discard this goal?", leave: "Discard" });

  // AX-2: after adding or removing an item, focus goes to the item meant (or to Add when none is left to go to)
  useEffect(() => {
    if (focusItem === null) return;
    if (focusItem === "add") addRef.current?.focus();
    else document.getElementById(`${id}-item-${focusItem}`)?.focus();
    setFocusItem(null);
  }, [focusItem, id]);

  const check = (): Errors => {
    const found: Errors = {};
    if (!title.trim()) found.title = "Give it a title.";
    if (textLength(description) > 1000) found.description = overLimitError(textLength(description), 1000) ?? undefined;   // FM-1
    if (!challenge && !items.some((i) => i.title.trim())) found.items = `Add at least one ${itemWord}.`;
    return found;
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const found = check();
    setErrors(found);
    const first = found.title ? `${id}-title` : found.description ? `${id}-description` : found.items ? `${id}-item-${items[0]?.key}` : null;
    if (first) { document.getElementById(first)?.focus(); return; }
    create.mutate({
      title, description, kind, progress: challenge ? "PERSONAL" : progress, ...(challenge ? { cadence } : {}),
      items: challenge ? [] : items.filter((i) => i.title.trim()).map((i) => ({ title: i.title, ...(i.dueOn ? { dueOn: i.dueOn } : {}) })),
    }, {
      onSuccess: () => { toast.success("Goal started."); onDone(); },
      onError: (err) => toastError(err, "start the goal"),                              // GF-3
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
        setErrors({});
      }} />
      <Field data-invalid={!!errors.title}>
        <FieldLabel htmlFor={`${id}-title`}>Title</FieldLabel>
        <Input id={`${id}-title`} placeholder="Read Dune together" maxLength={120} value={title} aria-invalid={!!errors.title}
               onChange={(e) => { setTitle(e.target.value); if (errors.title) setErrors((x) => ({ ...x, title: undefined })); }} />
        <FieldError errors={[errors.title ? { message: errors.title } : undefined]} />
      </Field>
      <Field data-invalid={!!errors.description}>
        <FieldLabel htmlFor={`${id}-description`}>Description (optional)</FieldLabel>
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
                <Input id={`${id}-item-${item.key}`} placeholder={kind === "MILESTONES" ? "Chapters 1–5" : "Book the room"} maxLength={160}
                       value={item.title} aria-invalid={i === 0 && !!errors.items}
                       onChange={(e) => {
                         setItems((list) => list.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)));
                         if (errors.items) setErrors((x) => ({ ...x, items: undefined }));
                       }} />
              </div>
              {/* DF-2a (#1233): at 200% on a phone the field, its calendar button and ✕ wrap rather than squeeze the date */}
              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-0 space-y-1">
                  <label htmlFor={`${id}-due-${item.key}`} className="text-xs text-muted-foreground">
                    <span className="sr-only">{kind === "MILESTONES" ? "Milestone" : "Item"} {i + 1} </span>Due
                  </label>
                  {/* R8C-7: day first and Lisbon's, whatever the browser's locale */}
                  <DateField id={`${id}-due-${item.key}`} future className="w-full max-w-48 min-w-0" value={item.dueOn}
                             calendarLabel={`Choose ${itemWord} ${i + 1}'s due date on a calendar`}
                             aria-describedby={item.dueOn && item.dueOn < today ? `${id}-past-${item.key}` : undefined}
                             onChange={(day) => setItems((list) => list.map((x, j) => (j === i ? { ...x, dueOn: day } : x)))} />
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
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={guard.requestClose}>Cancel</Button>
        <Button type="submit" aria-disabled={create.isPending || undefined}>{create.isPending ? "Starting…" : "Start goal"}</Button>
      </div>
      {guard.confirm}
      {leave.confirm}
    </form>
  );
}

import { PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Textarea } from "@/shared/ui/textarea";
import { useCreateGoal } from "./api";
import { TemplatePicker } from "./TemplatePicker";
import { RadioGroup, RadioOption } from "@/shared/ui/radio-group";
import { CharacterCount, overLimitError, textLength } from "@/shared/ui/CharacterCount";
import { toastError } from "@/shared/ui/toastError";
import { DateField } from "@/shared/ui/DateField";

/**
 * Managers start a goal (E36-S01): milestones (with due dates), a checklist or a challenge, personal or shared progress;
 * or start from a template that fills the form (E36-S03).
 */
export function NewGoalForm({ clubId, onDone }: { clubId: string; onDone: () => void }) {
  const create = useCreateGoal(clubId);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [long, setLong] = useState(false);                 // FM-1: tried to start a goal with a description over the limit
  const [kind, setKind] = useState<"MILESTONES" | "CHECKLIST" | "CHALLENGE">("MILESTONES");
  const [cadence, setCadence] = useState<"DAILY" | "WEEKLY">("DAILY");
  const [progress, setProgress] = useState<"PERSONAL" | "SHARED">("PERSONAL");
  const [items, setItems] = useState([{ title: "", dueOn: "" }]);
  const challenge = kind === "CHALLENGE";
  const valid = title.trim() && (challenge || items.some((i) => i.title.trim()));

  return (
    <form className="space-y-3 rounded-xl border p-4" onSubmit={(e) => {
      e.preventDefault();
      if (textLength(description) > 1000) { setLong(true); document.getElementById("goal-description")?.focus(); return; }   // FM-1
      create.mutate({ title, description, kind, progress: challenge ? "PERSONAL" : progress, ...(challenge ? { cadence } : {}),
        items: challenge ? [] : items.filter((i) => i.title.trim()).map((i) => ({ title: i.title, ...(i.dueOn ? { dueOn: i.dueOn } : {}) })) }, {
        onSuccess: () => { toast.success("Goal started"); onDone(); },
        onError: (err) => toastError(err, "create the goal"),
      });
    }}>
      <TemplatePicker onFill={(fill) => {
        setTitle(fill.title);
        setDescription(fill.description);
        setKind(fill.kind);
        setProgress(fill.progress);
        if (fill.cadence) setCadence(fill.cadence);
        setItems(fill.items.length ? fill.items : [{ title: "", dueOn: "" }]);
      }} />
      <Input aria-label="Goal title" placeholder="Read Dune together" maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} />
      <Textarea id="goal-description" aria-label="Description" placeholder="What is it, and why? (optional)" rows={2}
                value={description} onChange={(e) => setDescription(e.target.value)}
                aria-invalid={(long && textLength(description) > 1000) || undefined} aria-describedby={long && textLength(description) > 1000 ? "goal-description-count goal-description-error" : "goal-description-count"} />
      <CharacterCount id="goal-description-count" length={textLength(description)} limit={1000} className="block" />
      {long && textLength(description) > 1000 && <span id="goal-description-error" className="text-xs font-medium text-destructive-ink">{overLimitError(textLength(description), 1000)}</span>}
      <div className="flex flex-wrap gap-4 text-sm">
        <RadioGroup aria-label="Kind" className="flex flex-wrap gap-x-3 gap-y-0" value={kind} onValueChange={(k) => setKind(k as typeof kind)}>
          {(["MILESTONES", "CHECKLIST", "CHALLENGE"] as const).map((k) => (
            <RadioOption key={k} value={k} label={k === "MILESTONES" ? "Milestones" : k === "CHECKLIST" ? "Checklist" : "Challenge"} />
          ))}
        </RadioGroup>
        {challenge ? (
          <RadioGroup aria-label="How often" className="flex flex-wrap gap-x-3 gap-y-0" value={cadence} onValueChange={(c) => setCadence(c as typeof cadence)}>
            {(["DAILY", "WEEKLY"] as const).map((c) => <RadioOption key={c} value={c} label={c === "DAILY" ? "Every day" : "Every week"} />)}
          </RadioGroup>
        ) : (
        <RadioGroup aria-label="Progress" className="flex flex-wrap gap-x-3 gap-y-0" value={progress} onValueChange={(p) => setProgress(p as typeof progress)}>
          {(["PERSONAL", "SHARED"] as const).map((p) => <RadioOption key={p} value={p} label={p === "PERSONAL" ? "Each member's own" : "Shared by the club"} />)}
        </RadioGroup>
        )}
      </div>
      {challenge ? <p className="text-xs text-muted-foreground">Members check in once a {cadence === "DAILY" ? "day" : "week"}; days end at 04:00</p> : (
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{kind === "MILESTONES" ? "Milestones" : "Items"}</legend>
        {items.map((item, i) => (
          // PW-92 (#1074): on phones the title takes the row, the date and Remove go under it
          <div key={i} className="flex flex-wrap gap-2 sm:flex-nowrap">
            <Input aria-label={`Item ${i + 1}`} className="max-sm:basis-full" placeholder={kind === "MILESTONES" ? "Chapters 1-5" : "Book the room"} maxLength={160}
                   value={item.title} onChange={(e) => setItems((list) => list.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} />
            <DateField aria-label={`Item ${i + 1} due`} className="min-w-0 flex-1 sm:w-48 sm:flex-none" value={item.dueOn}
                       onChange={(day) => setItems((list) => list.map((x, j) => (j === i ? { ...x, dueOn: day } : x)))} />
            {items.length > 1 && (
              <Button type="button" variant="ghost" size="icon" aria-label={`Remove item ${i + 1}`}
                      onClick={() => setItems((list) => list.filter((_, j) => j !== i))}><XIcon aria-hidden="true" /></Button>
            )}
          </div>
        ))}
        <Button type="button" variant="outline" size="sm" onClick={() => setItems((list) => [...list, { title: "", dueOn: "" }])}>
          <PlusIcon aria-hidden="true" /> Add {kind === "MILESTONES" ? "a milestone" : "an item"}
        </Button>
      </fieldset>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onDone}>Cancel</Button>
        <Button type="submit" disabled={!valid || create.isPending}>Start goal</Button>
      </div>
    </form>
  );
}

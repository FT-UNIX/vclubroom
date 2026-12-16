import { ChevronDownIcon } from "lucide-react";
import { useId, useState } from "react";
import { cn } from "@/shared/lib/utils";
import { COMMON_QUESTIONS, linesFor } from "./commonQuestions";
import { shippedKeys, useJustAfterTheSwitch } from "@/features/platform";

/** HR-2 section 1, HR-10: disclosure buttons, one answer open at a time, all closed at first; static, so offline too. */
/** SW-7 (#1611 SWW-5): while it applies, the first question. */
const RELOG_QUESTION = {
  question: "Why did I have to log in again?",
  answer: ["We moved Clubroom to a new engine, and logging in again was needed once. Your messages, clubs and settings are as you left them."],
};

export function CommonQuestions() {
  const justAfter = useJustAfterTheSwitch();
  const questions = justAfter ? [RELOG_QUESTION, ...COMMON_QUESTIONS] : COMMON_QUESTIONS;
  const [open, setOpen] = useState<number | null>(null);
  const id = useId();
  return (
    <section aria-labelledby={`${id}-h`} className="space-y-2">
      <h2 id={`${id}-h`} className="text-lg font-semibold">Common questions</h2>
      <ul className="divide-y rounded-lg border">
        {questions.map(({ question, answer }, i) => (
          <li key={question}>
            <h3>
              <button type="button" aria-expanded={open === i} aria-controls={`${id}-${i}`} onClick={() => setOpen(open === i ? null : i)}
                      className="flex min-h-11 w-full items-center justify-between gap-2 px-3 py-2 text-left font-medium hover:bg-muted/50">
                {question}
                <ChevronDownIcon aria-hidden="true" className={cn("size-4 shrink-0 transition-transform", open === i && "rotate-180")} />
              </button>
            </h3>
            <div id={`${id}-${i}`} hidden={open !== i} className="space-y-2 px-3 pb-3 text-sm text-muted-foreground">
              {linesFor(answer, shippedKeys).map((p) => <p key={p}>{p}</p>)}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

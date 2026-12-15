import { useState } from "react";
import { Button } from "@/shared/ui/button";
import { lazyDialog } from "@/shared/ui/lazyDialog";
import type { Club } from "./api";

// The size budget (#1556): the form (its field, count and discard guard) loads when it's first wanted, not on every
// club page; preloaded on hover and focus, and a form that doesn't load says so (lazyDialog)
const Form = lazyDialog(() => import("./RevivalDialog").then((m) => m.RevivalForm));

/** "Request a revival" on an archived club (D-14): the button, and its form once pressed. */
export function RevivalDialog({ club }: { club: Club }) {
  const [open, setOpen] = useState(false);
  const loading = Form.useLoading(open);
  return (
    <>
      <Button variant="outline" size="sm" className="mt-2" busy={loading} onClick={() => setOpen(true)}
              onPointerEnter={() => void Form.preload().catch(() => undefined)} onFocus={() => void Form.preload().catch(() => undefined)}>
        Request a revival
      </Button>
      <Form.Dialog club={club} open={open} onClose={() => setOpen(false)} />
    </>
  );
}

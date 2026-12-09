import { lazy, Suspense, useState } from "react";

const Dialog = lazy(() => import("./CustomStatusDialog").then((m) => ({ default: m.CustomStatusDialog })));

/**
 * The custom status dialog, loaded when it first opens: its select, field and dialog code stay out of the first visit
 * (E43-S03 size check). Once opened it stays mounted, so closing still animates.
 */
export function CustomStatusDialog(props: { open: boolean; onClose: () => void }) {
  const [opened, setOpened] = useState(props.open);
  if (props.open && !opened) setOpened(true);
  if (!opened) return null;
  return <Suspense fallback={null}><Dialog {...props} /></Suspense>;
}

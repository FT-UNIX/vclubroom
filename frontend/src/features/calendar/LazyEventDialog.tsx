import { lazy, type ComponentProps, Suspense, useState } from "react";

/*
 * The event form (EventDialog: zod, react-hook-form, the media picker) for managers only: it loads on the first
 * opening, not with the events page every member opens (E43-S05: about 45 KB of the page's first visit). Kept
 * mounted after that, so closing keeps its animation and a second opening is instant.
 */
const EventDialog = lazy(() => import("./EventDialog").then((m) => ({ default: m.EventDialog })));

export function LazyEventDialog(props: ComponentProps<typeof EventDialog>) {
  const [opened, setOpened] = useState(props.open);
  if (props.open && !opened) setOpened(true);   // during render: the dialog mounts in the same commit it opens
  if (!opened) return null;
  return <Suspense fallback={null}><EventDialog {...props} /></Suspense>;
}

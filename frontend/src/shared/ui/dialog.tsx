import type { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { type ComponentProps, type ComponentType, createContext, startTransition, Suspense, useContext, useState } from "react"
import { deferredModule } from "./deferred"
import { DeferredBoundary } from "./deferredBoundary"
import { askToOpen, lightChildren, lightTrigger, useDoneOnMount, useLightPress } from "./lightTrigger"
import { useBackLayer } from "./backLayer"
import type * as Real from "./dialog-real"

/**
 * The dialog, with its code loaded when it first opens (E43-S15): Base UI's dialog and its focus management stay out of
 * a page's first visit. Nearly every dialog here is controlled (`open`) and renders nothing while closed, so a closed
 * one costs nothing; it loads as it opens. A DialogTrigger before then is a plain button with the real one's look,
 * that warms the code when pointed at or focused. Once opened, a dialog stays real, so closing still animates. The API
 * is the real one (./dialog-real): call sites don't change.
 */
const real = deferredModule(() => import("./dialog-real"))

/** For tests: how the real dialog's code is fetched (a failing load, say). */
export const setDialogImportForTests = real.setLoadForTests

const DialogState = createContext<{ live: boolean; open: () => void; attrs?: Record<string, unknown> }>({ live: true, open: () => {} })

function Dialog(props: DialogPrimitive.Root.Props) {
  const [used, setUsed] = useState(false)
  const press = useLightPress()                                // SM-2, SM-3 (#1697)
  // the headroom review: a load that fails shows the closed, light form again and says so (DeferredBoundary); a
  // controlled one is handed back closed, and isn't reopened by itself until its owner opens it again
  const [attempt, setAttempt] = useState(0)
  const [failedOpen, setFailedOpen] = useState(false)
  // a controlled one is cleared once its owner has it closed; an uncontrolled one by the next press (open below)
  // the code review: a controlled one is reopened by its owner (open = true), never by the light trigger, so its
  // failed load is forgotten here, once the owner has it closed; forget() does nothing unless the last load failed
  if (failedOpen && props.open !== undefined && !props.open) { real.forget(); setFailedOpen(false) }
  const failed = () => {
    setUsed(false)
    setAttempt((n) => n + 1)
    // the code review: a defaultOpen root too, or it would load, fail and load again forever
    if (props.open || props.defaultOpen) setFailedOpen(true)
    if (props.open) { props.onOpenChange?.(false, { reason: "none", event: new Event("error"), cancel: () => {}, isCanceled: false } as never) }
  }
  if (!used && !failedOpen && (props.open || props.defaultOpen)) setUsed(true)
  const light = <DialogState value={{ live: false, attrs: press.attrs, open: () => { press.press(); startTransition(() => { real.forget(); setFailedOpen(false); setUsed(true); if (props.open !== undefined) askToOpen(props.onOpenChange) }) } }}>{lightChildren(props.children)}</DialogState>
  return <DeferredBoundary key={attempt} fallback={light} onFailed={failed}><Suspense fallback={light}>{used ? <LiveDialog {...props} left={press.left} done={press.done} /> : light}</Suspense></DeferredBoundary>
}

function LiveDialog({ left, done, ...props }: DialogPrimitive.Root.Props & { left: boolean; done: () => void }) {
  const { Dialog: Root } = real.use()
  useDoneOnMount(done)
  // PT-33 (#1614): Back closes it first. An uncontrolled one (a DialogTrigger's) is held here, so Back can close it too
  const controlled = props.open !== undefined
  const [inner, setInner] = useState(props.defaultOpen ?? (!controlled && !left))   // SM-3: not if focus went elsewhere
  const open = controlled ? !!props.open : inner
  const onOpenChange: DialogPrimitive.Root.Props["onOpenChange"] = (next, details) => {
    if (!controlled) setInner(next)
    props.onOpenChange?.(next, details)
  }
  // a close by Back reads like any other to the caller's onOpenChange, with its own reason
  useBackLayer(open, () => onOpenChange(false, { reason: "history-back", event: new Event("popstate"), cancel: () => {}, isCanceled: false } as never))
  return <DialogState value={{ live: true, open: () => {} }}><Root {...props} open={open} onOpenChange={onOpenChange} defaultOpen={undefined} /></DialogState>
}

function DialogTrigger({ render, children, ...props }: DialogPrimitive.Trigger.Props) {
  const { live, open, attrs } = useContext(DialogState)
  if (live) {
    const { DialogTrigger: Trigger } = real.use()
    return <Trigger render={render} {...props}>{children}</Trigger>
  }
  return lightTrigger({ ...(props as ComponentProps<"button">), "data-slot": "dialog-trigger", "aria-haspopup": "dialog", "aria-expanded": false, ...attrs },
    render, children, open, real.preload)
}

/** Nothing while the dialog has never opened. */
function DialogContent(props: ComponentProps<typeof Real.DialogContent>) {
  const { live } = useContext(DialogState)
  if (!live) return null
  const { DialogContent: Content } = real.use()
  return <Content {...props} />
}

/** A part that only ever renders inside the content, so the real code is already loaded. */
function part<P extends object>(pick: (module: typeof Real) => ComponentType<P>) {
  return function Part(props: P) {
    const Component = pick(real.use())
    return <Component {...props} />
  }
}

const DialogClose = part((m) => m.DialogClose)
const DialogDescription = part((m) => m.DialogDescription)
const DialogFooter = part((m) => m.DialogFooter)
const DialogHeader = part((m) => m.DialogHeader)
const DialogOverlay = part((m) => m.DialogOverlay)
const DialogPortal = part((m) => m.DialogPortal)
const DialogTitle = part((m) => m.DialogTitle)

/** Loads the real code and waits: the unit tests' setup does, so components render as they did before. */
export const loadDialog = real.load

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}

import type { Menu as MenuPrimitive } from "@base-ui/react/menu"
import { type ComponentProps, type ComponentType, createContext, startTransition, Suspense, useContext, useState } from "react"
import { deferredModule } from "./deferred"
import { DeferredBoundary } from "./deferredBoundary"
import { askToOpen, lightChildren, lightTrigger, useDoneOnMount, useLightPress } from "./lightTrigger"
import type * as Real from "./dropdown-menu-real"

/**
 * The dropdown menu, with its code loaded on first use (E43-S15, the #718 pattern for every menu): Base UI's menu and
 * its positioning (about 45 KB) stay out of a page's first visit. Until the menu is used its trigger is a plain button
 * with the real trigger's look, name and ARIA, and its content renders nothing. Pointing at the trigger or focusing it
 * starts the download; a click swaps in the real menu, already open, in a transition, so the same trigger stays on
 * screen meanwhile and nothing moves. A controlled menu (`open`) loads when it opens. Once used, a menu stays real.
 * The API is the real one (./dropdown-menu-real): call sites don't change. A menu that is itself loaded on demand can
 * import the real module directly and skip this step.
 */
const real = deferredModule(() => import("./dropdown-menu-real"))

/** For tests: how the real menu's code is fetched (a failing load, say). */
export const setMenuImportForTests = real.setLoadForTests

/** Whether this menu's real code is in use, and how a trigger asks for it. */
const MenuState = createContext<{ live: boolean; open: () => void; attrs?: Record<string, unknown> }>({ live: true, open: () => {} })

function DropdownMenu(props: MenuPrimitive.Root.Props) {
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
  if (!used && !failedOpen && (props.open || props.defaultOpen)) setUsed(true)   // a controlled or default-open menu: real at once
  const light = <MenuState value={{ live: false, attrs: press.attrs, open: () => { press.press(); startTransition(() => { real.forget(); setFailedOpen(false); setUsed(true); if (props.open !== undefined) askToOpen(props.onOpenChange) }) } }}>{lightChildren(props.children)}</MenuState>
  return <DeferredBoundary key={attempt} fallback={light} onFailed={failed}><Suspense fallback={light}>{used ? <LiveMenu {...props} left={press.left} done={press.done} /> : light}</Suspense></DeferredBoundary>
}

function LiveMenu({ left, done, ...props }: MenuPrimitive.Root.Props & { left: boolean; done: () => void }) {
  const { DropdownMenu: Root } = real.use()
  useDoneOnMount(done)
  // Opened by its trigger's first click: the real menu starts open (a controlled one keeps its own `open`), unless
  // focus went elsewhere while it loaded (SM-3)
  return <MenuState value={{ live: true, open: () => {} }}><Root {...props} defaultOpen={props.defaultOpen ?? (props.open === undefined ? !left : undefined)} /></MenuState>
}

function DropdownMenuTrigger({ render, children, ...props }: MenuPrimitive.Trigger.Props) {
  const { live, open, attrs } = useContext(MenuState)
  if (live) {
    const { DropdownMenuTrigger: Trigger } = real.use()
    return <Trigger render={render} {...props}>{children}</Trigger>
  }
  return lightTrigger({
    ...(props as ComponentProps<"button">), "data-slot": "dropdown-menu-trigger", "aria-haspopup": "menu", "aria-expanded": false, ...attrs,
  }, render, children, open, real.preload)
}

/** The light content: nothing until the menu is used. */
function DropdownMenuContent(props: ComponentProps<typeof Real.DropdownMenuContent>) {
  const { live } = useContext(MenuState)
  if (!live) return null
  const { DropdownMenuContent: Content } = real.use()
  return <Content {...props} />
}

/** A part that only ever renders inside the content, so the real code is already loaded. */
function part<P extends object>(pick: (module: typeof Real) => ComponentType<P>) {
  return function Part(props: P) {
    const Component = pick(real.use())
    return <Component {...props} />
  }
}

const DropdownMenuPortal = part((m) => m.DropdownMenuPortal)
const DropdownMenuGroup = part((m) => m.DropdownMenuGroup)
const DropdownMenuLabel = part((m) => m.DropdownMenuLabel)
const DropdownMenuItem = part((m) => m.DropdownMenuItem)
const DropdownMenuCheckboxItem = part((m) => m.DropdownMenuCheckboxItem)
const DropdownMenuRadioGroup = part((m) => m.DropdownMenuRadioGroup)
const DropdownMenuRadioItem = part((m) => m.DropdownMenuRadioItem)
const DropdownMenuSeparator = part((m) => m.DropdownMenuSeparator)
const DropdownMenuShortcut = part((m) => m.DropdownMenuShortcut)
const DropdownMenuSub = part((m) => m.DropdownMenuSub)
const DropdownMenuSubTrigger = part((m) => m.DropdownMenuSubTrigger)
const DropdownMenuSubContent = part((m) => m.DropdownMenuSubContent)

/** Loads the real code and waits: the unit tests' setup does, so components render as they did before. */
export const loadDropdownMenu = real.load

export {
  DropdownMenu,
  DropdownMenuPortal,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
}

import { type ComponentProps, cloneElement, isValidElement, type KeyboardEvent, type MouseEvent, type ReactElement, type ReactNode, useEffect, useState } from "react"

/**
 * A trigger before its component's code is here: a button with the given props, or the `render` element given them
 * (as Base UI does), that warms the code when pointed at or focused and asks for it on click.
 */
export function lightTrigger(own: ComponentProps<"button"> & Record<`data-${string}` | `aria-${string}`, unknown>,
                             render: unknown, children: ReactNode, open: () => void, preload: () => void) {
  const props = {
    type: "button" as const, ...own,
    onPointerEnter: chain(own.onPointerEnter, preload), onFocus: chain(own.onFocus, () => { if (!refocusing) preload() }),
    onClick: (event: MouseEvent<HTMLButtonElement>) => { own.onClick?.(event); notePress(event.currentTarget); noteOpen(event); open() },
    // FV6-1 (#1742): Space opens on its keydown, as Base UI's own trigger does. A button's Space click comes only on
    // keyup, on the same element, so a re-render in between (the code warming on focus) could lose it, leaving the
    // menu shut; the keydown's default is stopped, so no second click follows
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
      own.onKeyDown?.(event)
      if (event.defaultPrevented || event.key !== " " || event.repeat) return
      event.preventDefault()
      notePress(event.currentTarget)
      noteOpen({ detail: 0 })
      open()
    },
  }
  if (isValidElement(render)) {
    const element = render as ReactElement<ComponentProps<"button">>
    const className = [element.props.className, own.className].filter(Boolean).join(" ") || undefined
    return cloneElement(element, { ...props, className }, children ?? element.props.children)
  }
  return <button {...props}>{children}</button>
}

function chain<E>(first: ((event: E) => void) | undefined, then: () => void) {
  return (event: E) => {
    first?.(event)
    then()
  }
}

/** A root's children before its code is here: a render function (Base UI's payload form) gets no payload yet. */
export function lightChildren(children: unknown): ReactNode {
  return typeof children === "function" ? (children as (state: { payload: undefined }) => ReactNode)({ payload: undefined }) : children as ReactNode
}

/**
 * A controlled root (`open`) whose light trigger was clicked: its owner opens it, as Base UI's trigger would have asked.
 * There's no Base UI event yet, so the details are a stand-in with the trigger-press reason.
 */
export function askToOpen(onOpenChange: unknown) {
  (onOpenChange as ((open: boolean, details: { reason: string }) => void) | undefined)?.(true, { reason: "trigger-press" })
}

/*
 * P1699-5: a light trigger whose code then fails to load is drawn afresh (the boundary remounts it), so the focus it
 * had falls to the page. A press notes which trigger it was (its slot, and which of those on the page), and the
 * boundary puts focus on that place's new trigger, unless focus has gone somewhere on purpose meanwhile.
 */
let pressed: { selector: string; index: number; at: number } | null = null
let byKeyboard = false

/**
 * FV-6 (#1742): a menu opened with Enter starts on its first item, as Space does. Enter reaches a button as a click
 * with no pointer (detail 0), which Base UI opens like a pointer's, highlighting nothing; the menu's content asks here.
 */
export function noteOpen(event: { detail: number }) {
  byKeyboard = event.detail === 0
}
export function takeKeyboardOpen(): boolean {
  const was = byKeyboard
  byKeyboard = false
  return was
}
let refocusing = false

export function notePress(element: Element) {
  const slot = element.getAttribute("data-slot")
  const popup = element.getAttribute("aria-haspopup")
  const selector = slot ? `[data-slot="${slot}"]` : popup ? `[aria-haspopup="${popup}"]` : null
  pressed = selector ? { selector, index: [...document.querySelectorAll(selector)].indexOf(element), at: Date.now() } : null
}

/** A load that worked: the press it answered is done with. */
export function clearPress() {
  pressed = null
}

/** Whether this focus is ours (P1699-5), not the person's: it doesn't warm the code that just failed. */
export const isRefocusing = () => refocusing

export function refocusPressed() {
  const was = pressed
  pressed = null
  if (!was || was.index < 0 || Date.now() - was.at > 30_000) return
  setTimeout(() => {
    const active = document.activeElement
    if (active && active !== document.body) return
    refocusing = true
    try { document.querySelectorAll<HTMLElement>(was.selector)[was.index]?.focus() } finally { refocusing = false }
  }, 0)
}

/** SM-2 (#1697): how long a pressed light trigger waits for its code before it says it's busy. */
export const LIGHT_BUSY_AFTER_MS = 300

/**
 * SM-2, SM-3, SG-3 (#1697): a light trigger pressed while its code loads. Past LIGHT_BUSY_AFTER_MS it's `busy`
 * (aria-busy, and theme.css's spinner over it, [data-light-busy]); and if focus goes somewhere else meanwhile, `left`,
 * so the real one mounts closed and doesn't pull focus back. `attrs` go on the light trigger; `press` on its press (an
 * urgent update, outside the transition that swaps the real one in); `done` once the real one is there.
 */
export function useLightPress() {
  const [pressed, setPressed] = useState(false)
  const [slow, setSlow] = useState(false)
  const [left, setLeft] = useState(false)
  useEffect(() => {
    if (!pressed) return
    const timer = setTimeout(() => setSlow(true), LIGHT_BUSY_AFTER_MS)
    const moved = (event: FocusEvent) => {
      if (event.target instanceof Element && !event.target.closest("[data-light-pressed]")) setLeft(true)
    }
    document.addEventListener("focusin", moved)
    return () => { clearTimeout(timer); document.removeEventListener("focusin", moved) }
  }, [pressed])
  const busy = pressed && slow
  return {
    left,
    attrs: { ...(pressed ? { "data-light-pressed": "" } : {}), ...(busy ? { "aria-busy": true, "data-light-busy": "" } : {}) },
    press: () => { setPressed(true); setSlow(false); setLeft(false) },
    done: () => { setPressed(false); setSlow(false) },
  }
}

/** The real root, once there, tells its light press it's done (SM-2). */
export function useDoneOnMount(done: () => void) {
  useEffect(() => { done() }, [])                   // eslint-disable-line react-hooks/exhaustive-deps -- once, on mount
}

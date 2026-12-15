import { type ComponentProps, cloneElement, isValidElement, type MouseEvent, type ReactElement, type ReactNode } from "react"

/**
 * A trigger before its component's code is here: a button with the given props, or the `render` element given them
 * (as Base UI does), that warms the code when pointed at or focused and asks for it on click.
 */
export function lightTrigger(own: ComponentProps<"button"> & Record<`data-${string}` | `aria-${string}`, unknown>,
                             render: unknown, children: ReactNode, open: () => void, preload: () => void) {
  const props = {
    type: "button" as const, ...own,
    onPointerEnter: chain(own.onPointerEnter, preload), onFocus: chain(own.onFocus, () => { if (!refocusing) preload() }),
    onClick: (event: MouseEvent<HTMLButtonElement>) => { own.onClick?.(event); notePress(event.currentTarget); open() },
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

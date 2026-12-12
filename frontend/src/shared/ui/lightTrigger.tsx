import { type ComponentProps, cloneElement, isValidElement, type ReactElement, type ReactNode } from "react"

/**
 * A trigger before its component's code is here: a button with the given props, or the `render` element given them
 * (as Base UI does), that warms the code when pointed at or focused and asks for it on click.
 */
export function lightTrigger(own: ComponentProps<"button"> & Record<`data-${string}` | `aria-${string}`, unknown>,
                             render: unknown, children: ReactNode, open: () => void, preload: () => void) {
  const props = {
    type: "button" as const, ...own,
    onPointerEnter: chain(own.onPointerEnter, preload), onFocus: chain(own.onFocus, preload), onClick: chain(own.onClick, open),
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

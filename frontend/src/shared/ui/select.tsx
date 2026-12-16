import type { Select as SelectPrimitive } from "@base-ui/react/select"
import { cn } from "cn"
import { ChevronDownIcon } from "lucide-react"
import {
  type ComponentProps, type ComponentType, createContext, type KeyboardEvent, type ReactNode, startTransition, Suspense, useContext, useState,
} from "react"
import { deferredModule } from "./deferred"
import { DeferredBoundary } from "./deferredBoundary"
import { askToOpen, isRefocusing, lightChildren, notePress, useDoneOnMount, useLightPress } from "./lightTrigger"
import type * as Real from "./select-real"
import { selectTriggerClass } from "./select-styles"

/**
 * The select, with its code loaded on first use (E43-S15): Base UI's select and its positioning (about 40 KB) stay
 * out of a page's first visit. Until then the trigger is a combobox button with the real one's look, ARIA and current
 * label (from `items`, which every select here passes), and the list renders nothing. Pointing at it or focusing it
 * starts the download; a click, or ArrowDown/ArrowUp, swaps in the real select, already open, in a transition, so the
 * same trigger stays on screen meanwhile. Once used, a select stays real. The API is the real one (./select-real).
 */
const real = deferredModule(() => import("./select-real"))

type Items = SelectPrimitive.Root.Props<unknown>["items"]

const SelectState = createContext<{ live: boolean; open: () => void; label?: ReactNode; empty: boolean; disabled?: boolean; attrs?: Record<string, unknown> }>({
  live: true, open: () => {}, empty: false,
})

/** The label `items` gives a value: an array of { value, label }, or a record. */
function labelOf(items: Items, value: unknown): ReactNode | undefined {
  // #1802: an empty choice is an item too ("Every action", "Label: automatic": ChoiceSelect's "" is null), so its label
  // shows before the select is used, as the native select's did
  if (Array.isArray(items)) return (items as { value: unknown; label: ReactNode }[]).find((item) => item.value === (value ?? null))?.label
  if (value === null || value === undefined) return undefined
  if (items && typeof items === "object") return (items as Record<string, ReactNode>)[String(value)]
  return undefined
}

function Select<Value>(props: SelectPrimitive.Root.Props<Value>) {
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
  const value = props.value !== undefined ? props.value : props.defaultValue
  const label = labelOf(props.items as Items, value)
  const open = () => {
    press.press()
    startTransition(() => {
      real.forget()
      setFailedOpen(false)
      setUsed(true)
      if (props.open !== undefined) askToOpen(props.onOpenChange)
    })
  }
  const light = (
    <SelectState value={{ live: false, open, label, empty: label === undefined, disabled: props.disabled, attrs: press.attrs }}>
      {lightChildren(props.children)}
    </SelectState>
  )
  return <DeferredBoundary key={attempt} fallback={light} onFailed={failed}><Suspense fallback={light}>{used ? <LiveSelect {...(props as SelectPrimitive.Root.Props<unknown>)} left={press.left} done={press.done} /> : light}</Suspense></DeferredBoundary>
}

function LiveSelect({ left, done, ...props }: SelectPrimitive.Root.Props<unknown> & { left: boolean; done: () => void }) {
  const { Select: Root } = real.use()
  useDoneOnMount(done)
  return (
    <SelectState value={{ live: true, open: () => {}, empty: false }}>
      <Root {...props} defaultOpen={props.defaultOpen ?? (props.open === undefined ? !left : undefined)} />
    </SelectState>
  )
}

function SelectTrigger({ className, size = "default", children, ...props }: ComponentProps<typeof Real.SelectTrigger>) {
  const state = useContext(SelectState)
  if (state.live) {
    const { SelectTrigger: Trigger } = real.use()
    return <Trigger className={className} size={size} {...props}>{children}</Trigger>
  }
  const own = props as ComponentProps<"button">
  const openFromKeys = (event: KeyboardEvent<HTMLButtonElement>) => {
    own.onKeyDown?.(event)
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      notePress(event.currentTarget)
      state.open()
    }
  }
  return (
    <button type="button" role="combobox" aria-expanded={false} aria-haspopup="listbox" data-slot="select-trigger" data-size={size}
            data-placeholder={state.empty ? "" : undefined} disabled={state.disabled} {...state.attrs} {...own}
            className={cn(selectTriggerClass, typeof className === "string" ? className : undefined)}
            onPointerEnter={(event) => { own.onPointerEnter?.(event); real.preload() }}
            onFocus={(event) => { own.onFocus?.(event); if (!isRefocusing()) real.preload() }}
            onClick={(event) => { own.onClick?.(event); notePress(event.currentTarget); state.open() }}
            onKeyDown={openFromKeys}>
      {children}
      <ChevronDownIcon aria-hidden="true" className="pointer-events-none size-4 text-muted-foreground" />
    </button>
  )
}

function SelectValue({ className, placeholder, children, ...props }: ComponentProps<typeof Real.SelectValue>) {
  const state = useContext(SelectState)
  if (state.live) {
    const { SelectValue: Value } = real.use()
    return <Value className={className} placeholder={placeholder} {...props}>{children}</Value>
  }
  return (
    <span data-slot="select-value" data-placeholder={state.empty ? "" : undefined}
          className={cn("flex flex-1 text-left", typeof className === "string" ? className : undefined)}>
      {state.empty ? placeholder : state.label}
    </span>
  )
}

/** Nothing until the select is used. */
function SelectContent(props: ComponentProps<typeof Real.SelectContent>) {
  const { live } = useContext(SelectState)
  if (!live) return null
  const { SelectContent: Content } = real.use()
  return <Content {...props} />
}

/** A part that only ever renders inside the content, so the real code is already loaded. */
function part<P extends object>(pick: (module: typeof Real) => ComponentType<P>) {
  return function Part(props: P) {
    const Component = pick(real.use())
    return <Component {...props} />
  }
}

const SelectGroup = part((m) => m.SelectGroup)
const SelectItem = part((m) => m.SelectItem)
const SelectLabel = part((m) => m.SelectLabel)
const SelectScrollDownButton = part((m) => m.SelectScrollDownButton)
const SelectScrollUpButton = part((m) => m.SelectScrollUpButton)
const SelectSeparator = part((m) => m.SelectSeparator)

/** Loads the real code and waits: the unit tests' setup does, so components render as they did before. */
export const loadSelect = real.load

export {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
}

/**
 * E57-S07 (AUDIT P-4): the shared select in place of native <select>, for a plain list of choices. "" is "nothing
 * chosen": its option (an "Every action" or "Automatic") shows as the value and can be picked again; without one the
 * placeholder shows. Name it with id (and a FieldLabel) or aria-label. Phones get the same list as a popup, 44 px rows.
 */
function ChoiceSelect<T extends string>({ value, onValueChange, options, placeholder, id, className, size, disabled, ...aria }: {
  value: T | ""
  onValueChange: (value: T | "") => void
  options: readonly { value: T | ""; label: string }[]
  placeholder?: string
  id?: string
  className?: string
  size?: "sm" | "default"
  disabled?: boolean
  "aria-label"?: string
  "aria-invalid"?: boolean
}) {
  const items = options.map((o) => ({ value: o.value === "" ? null : o.value, label: o.label }))
  return (
    <Select value={value === "" ? null : value} onValueChange={(next) => onValueChange((next ?? "") as T | "")} items={items} disabled={disabled}>
      <SelectTrigger id={id} size={size} className={cn("pointer-coarse:min-h-11", className)} {...aria}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value ?? ""} value={item.value} className="pointer-coarse:min-h-11">{item.label}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export { ChoiceSelect }

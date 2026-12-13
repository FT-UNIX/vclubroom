"use client"

import { type ReactNode, useId } from "react"
import { Radio as RadioPrimitive } from "@base-ui/react/radio"
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group"
import { cn } from "cn"

/**
 * E57-S07 (AUDIT P-4): the one radio group, in place of native radios. Arrow keys move between options. Give the group
 * aria-label or aria-labelledby; each option is a row with its label (RadioOption), at least 44 px tall on touch screens.
 */
function RadioGroup({ className, ...props }: RadioGroupPrimitive.Props) {
  return <RadioGroupPrimitive data-slot="radio-group" className={cn("grid gap-1", className)} {...props} />
}

function Radio({ className, ...props }: RadioPrimitive.Root.Props) {
  return (
    <RadioPrimitive.Root
      data-slot="radio"
      className={cn(
        "relative inline-flex size-4 shrink-0 items-center justify-center rounded-full border border-input bg-background shadow-xs transition-colors outline-hidden dark:bg-input/30",
        "focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring",
        "aria-invalid:border-destructive data-checked:border-primary",
        "data-disabled:cursor-not-allowed data-disabled:opacity-50",
        className
      )}
      {...props}
    >
      <RadioPrimitive.Indicator data-slot="radio-indicator" className="size-2 rounded-full bg-primary" />
    </RadioPrimitive.Root>
  )
}

/** One option: the radio, its label and an optional line under it; the whole row is the target. */
function RadioOption({ value, label, description, disabled, className }: {
  value: string; label: ReactNode; description?: ReactNode; disabled?: boolean; className?: string
}) {
  return (
    <label data-slot="radio-option"
           className={cn("flex items-start gap-3 rounded-md py-1.5 text-sm pointer-coarse:min-h-11 pointer-coarse:items-center",
                         "has-data-disabled:cursor-not-allowed has-data-disabled:opacity-50", className)}>
      <Radio value={value} disabled={disabled} className={cn(description ? "mt-0.5 pointer-coarse:mt-0" : undefined)} />
      <span className="grid gap-0.5">
        <span className="leading-snug">{label}</span>
        {description && <span className="text-muted-foreground">{description}</span>}
      </span>
    </label>
  )
}

/** A radio group with its visible question above it ("What happened"), which names the group. */
function RadioFieldset({ legend, legendClassName, className, groupClassName, children, ...props }: Omit<RadioGroupPrimitive.Props, "className"> & {
  legend: ReactNode; legendClassName?: string; className?: string; groupClassName?: string
}) {
  const id = useId()
  return (
    <div className={cn("space-y-1.5", className)}>
      <div id={id} className={cn("text-sm font-medium", legendClassName)}>{legend}</div>
      <RadioGroup aria-labelledby={id} className={groupClassName} {...props}>{children}</RadioGroup>
    </div>
  )
}

export { RadioGroup, Radio, RadioOption, RadioFieldset }

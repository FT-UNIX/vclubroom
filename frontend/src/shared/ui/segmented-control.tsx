"use client"

import type { ReactNode } from "react"
import { Toggle } from "@base-ui/react/toggle"
import { ToggleGroup } from "@base-ui/react/toggle-group"
import { cn } from "cn"

/**
 * E57-S07 (AUDIT P-4): two to four views of the same thing (Posts or Chat, All or Unread). Exactly one is on: pressing
 * the pressed one keeps it. Not for navigation between pages (TabRow), and not for settings that save (RadioGroup).
 */
function SegmentedControl<T extends string>({ value, onValueChange, options, label, className, size = "default" }: {
  value: T
  onValueChange: (value: T) => void
  options: readonly { value: T; label: ReactNode; title?: string }[]
  /** Names the group for screen readers: "View". */
  label: string
  className?: string
  size?: "sm" | "default"
}) {
  return (
    <ToggleGroup
      data-slot="segmented-control"
      aria-label={label}
      value={[value]}
      onValueChange={(next) => { if (next[0] !== undefined) onValueChange(next[0] as T) }}
      className={cn("inline-flex shrink-0 items-center rounded-lg border bg-background p-0.5", className)}
    >
      {options.map((option) => (
        <Toggle
          key={option.value}
          value={option.value}
          title={option.title}
          data-slot="segmented-control-item"
          className={cn(
            "inline-flex items-center justify-center gap-1.5 rounded-md px-3 text-sm whitespace-nowrap text-muted-foreground transition-colors outline-hidden",
            // #1848 (LY-5): 44 px on touch, and as wide for a short one ("All")
            size === "sm" ? "h-7 pointer-coarse:h-11" : "h-8 pointer-coarse:h-11", "pointer-coarse:min-w-11",
            "hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring",
            "data-pressed:bg-muted data-pressed:font-medium data-pressed:text-foreground",
            "[&_svg]:size-4 [&_svg]:shrink-0"
          )}
        >
          {option.label}
        </Toggle>
      ))}
    </ToggleGroup>
  )
}

export { SegmentedControl }

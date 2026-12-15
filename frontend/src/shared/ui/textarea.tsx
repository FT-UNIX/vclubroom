import * as React from "react"
import { cn } from "cn"
import { useFieldError, withFieldError } from "@/shared/ui/field"

function Textarea({ className, ...rest }: React.ComponentProps<"textarea">) {
  const props = withFieldError(rest, useFieldError())          // #1111: its Field's error, if one shows
  return (
    <textarea
      dir="auto"                                         // PT-8 (#1233): what people write keeps its own direction
      data-slot="textarea"
      className={cn(
        "flex field-sizing-content min-h-16 w-full rounded-lg border border-input bg-muted px-2.5 py-2 text-base transition-colors outline-hidden placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:pointer-fine:text-sm dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40",
        className
      )}
      {...props}
    />
  )
}

export { Textarea }

import * as React from "react"
import { Input as InputPrimitive } from "@base-ui/react/input"
import { cn } from "cn"
import { useFieldError, withFieldError } from "@/shared/ui/field"

/**
 * Addresses are typed as they are (E42-S06, support T-5): URL and email fields switch off autocorrect, capitals and
 * spellcheck, and URL fields bring up the URL keyboard. A field can still override each of them.
 */
/**
 * R8C-28 (#1849): what's searched for is typed as it is too: no autocorrect ("joao" never becomes "Joan") and no
 * capital first letter. Raw search inputs outside Input spread it themselves.
 */
export const SEARCH_FIELD: React.ComponentProps<"input"> = { autoCapitalize: "none", autoCorrect: "off", spellCheck: false }

const ADDRESS_FIELD: Partial<Record<string, React.ComponentProps<"input">>> = {
  url: { inputMode: "url", autoCapitalize: "none", autoCorrect: "off", spellCheck: false },
  email: { inputMode: "email", autoCapitalize: "none", autoCorrect: "off", spellCheck: false },
  search: SEARCH_FIELD,
}

function Input({ className, type, ...rest }: React.ComponentProps<"input">) {
  const props = withFieldError(rest, useFieldError())          // #1111: its Field's error, if one shows
  return (
    <InputPrimitive
      // PT-8 (#1233): names and titles people type keep their own direction; addresses, numbers and dates stay as they are
      {...(!type || type === "text" || type === "search" ? { dir: "auto" } : undefined)}
      {...(type ? ADDRESS_FIELD[type] : undefined)}
      type={type}
      data-slot="input"
      className={cn(
        "h-9 pointer-coarse:h-11 w-full min-w-0 rounded-lg border border-input bg-muted px-2.5 py-1 text-base transition-colors outline-hidden file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:pointer-fine:text-sm dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40",
        className
      )}
      {...props}
    />
  )
}

export { Input }

import { useEffect } from "react"
import { useTheme } from "next-themes"
import { Toaster as Sonner, type ToasterProps } from "sonner"
import { useSessionEnded } from "@/shared/lib/sessionEnded"
import { CircleCheckIcon, InfoIcon, TriangleAlertIcon, OctagonXIcon, Loader2Icon } from "lucide-react"

/**
 * WCAG 2.2.1 (E57-S03): Sonner pauses its timers while the pointer is over the toasts, but not while one has keyboard
 * focus (after Alt+T or Tab). Focus moving in or out is passed on as the mouseover / mouseout Sonner listens for.
 */
function usePauseWhileFocused() {
  useEffect(() => {
    const inToaster = (node: EventTarget | null) => node instanceof Element && !!node.closest("[data-sonner-toaster]")
    const onIn = (event: FocusEvent) => {
      if (inToaster(event.target) && !inToaster(event.relatedTarget)) {
        event.target!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: null }))
      }
    }
    const onOut = (event: FocusEvent) => {
      if (inToaster(event.target) && !inToaster(event.relatedTarget)) {
        event.target!.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: event.relatedTarget }))
      }
    }
    document.addEventListener("focusin", onIn)
    document.addEventListener("focusout", onOut)
    return () => {
      document.removeEventListener("focusin", onIn)
      document.removeEventListener("focusout", onOut)
    }
  }, [])
}

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = "system" } = useTheme()
  usePauseWhileFocused()
  // EF-1 (#1221): once the session ended under the page, its failures say nothing ("HTTP 401"): the banner speaks.
  // Log in is a full load, so nothing queued meanwhile comes back.
  const ended = useSessionEnded()
  if (ended) return null

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group"
      // #1089 (TZ, low): the distance from the edges in rem, so it grows with the browser's text size (phones' bottom is
      // theme.css's, above the tab bar and the keyboard)
      offset="1.5rem"
      mobileOffset="1rem"
      icons={{
        success: (
          <CircleCheckIcon className="size-4" />
        ),
        info: (
          <InfoIcon className="size-4" />
        ),
        warning: (
          <TriangleAlertIcon className="size-4" />
        ),
        error: (
          <OctagonXIcon className="size-4" />
        ),
        loading: (
          <Loader2Icon className="size-4 animate-spin" />
        ),
      }}
      style={
        {
          "--normal-bg": "var(--toast)",
          "--normal-text": "var(--on-toast)",
          "--normal-border": "transparent",
          "--border-radius": "var(--radius)",
        } as React.CSSProperties
      }
      toastOptions={{
        classNames: {
          toast: "cn-toast",
        },
      }}
      {...props}
    />
  )
}

export { Toaster }

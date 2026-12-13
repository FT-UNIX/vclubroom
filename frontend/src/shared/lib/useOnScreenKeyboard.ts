import { useEffect, useState } from "react";
import { onScreenKeyboard } from "@/shared/chat/Composer";

/** Whether a phone's on-screen keyboard is up now (shared/chat's onScreenKeyboard), following the visual viewport. */
export function useOnScreenKeyboard(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const update = () => setOpen(onScreenKeyboard());
    update();
    const vv = window.visualViewport;
    vv?.addEventListener("resize", update);
    window.addEventListener("resize", update);
    return () => {
      vv?.removeEventListener("resize", update);
      window.removeEventListener("resize", update);
    };
  }, []);
  return open;
}

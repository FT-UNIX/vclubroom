import { useEffect, useRef } from "react";
import { sendHeartbeat } from "./api";
import { setIdle } from "./idle";

/** Idle after this long without input: shown as Away (E32-S06). */
export const IDLE_AFTER_MS = 10 * 60_000;
const BEAT_EVERY_MS = 60_000;

/**
 * While the app is open for a signed-in person, tells the server every minute that they're here and whether they're
 * active (any input in the last 10 minutes), and at once when that changes. Renders nothing.
 */
export function PresenceHeartbeat() {
  const lastInput = useRef(Date.now());
  const wasActive = useRef(true);

  useEffect(() => {
    const beat = () => {
      const active = Date.now() - lastInput.current < IDLE_AFTER_MS;
      wasActive.current = active;
      setIdle(!active);                                            // my own badge shows Away too (E44-S01)
      void sendHeartbeat(active).catch(() => {});
    };
    const onInput = () => {
      lastInput.current = Date.now();
      if (!wasActive.current) beat();                                // back from Away: say so now
    };
    const events = ["pointerdown", "keydown", "scroll", "pointermove"] as const;
    events.forEach((e) => window.addEventListener(e, onInput, { passive: true }));
    beat();
    const timer = window.setInterval(beat, BEAT_EVERY_MS);
    return () => {
      window.clearInterval(timer);
      events.forEach((e) => window.removeEventListener(e, onInput));
    };
  }, []);
  return null;
}

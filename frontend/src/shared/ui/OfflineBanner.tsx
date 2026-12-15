import { useEffect, useRef, useState } from "react";
import { useOnline } from "@/shared/lib/useOnline";
import { AppBanner, BANNER_RANK } from "./AppBanner";

/**
 * PT-9 (HP-1, #1628): while the browser is offline, the top banner says so (only chat messages queue); once it's back,
 * "Back online." for 3 s. Polite, never covering the page.
 */
export function OfflineBanner() {
  const online = useOnline();
  const [back, setBack] = useState(false);
  const wasOffline = useRef(false);
  useEffect(() => {
    if (!online) { wasOffline.current = true; setBack(false); return; }
    if (!wasOffline.current) return;
    wasOffline.current = false;
    setBack(true);
    const timer = setTimeout(() => setBack(false), 3000);
    return () => clearTimeout(timer);
  }, [online]);
  if (online && !back) return null;
  return (
    <AppBanner rank={BANNER_RANK.offline}>
      <p role="status" className="border-b bg-muted py-2 text-center text-sm">
        {online ? "Back online." : "You're offline. Messages will send when you're back."}
      </p>
    </AppBanner>
  );
}

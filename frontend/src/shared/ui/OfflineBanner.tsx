import { useEffect, useRef, useState } from "react";
import { useOnline } from "@/shared/lib/useOnline";
import { BANNER_RANK, StatusBanner } from "./AppBanner";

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
  // WG-4 (#1748): its status region is always there, so the words are read when they come
  return (
    <StatusBanner rank={BANNER_RANK.offline} wants={!online || back} className="border-b bg-muted py-2 text-center text-sm">
      {online ? "Back online." : "You're offline. Messages will send when you're back."}
    </StatusBanner>
  );
}

import { useEffect, useState } from "react";

/** HO-1 (#1438): the time now, read again every `every` ms, so "happening now" ends while the page stays open. */
export function useNow(every = 60_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(id);
  }, [every]);
  return now;
}

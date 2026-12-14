import { useEffect, useRef } from "react";
import { useSearchParams } from "@/shared/navigation";
import { jumpTo } from "./jumpTo";

/**
 * MS-14 (#1070): a notice's link names an item on a list page (?request=…, ?notice=…). Once that item's row is on the
 * page, it's brought into view, highlighted and focused (PT-14), and the parameter leaves the address, so Back or a
 * reload doesn't jump again. `ready` is when the list has loaded: an item that isn't there then just drops the
 * parameter.
 */
export function useJumpToParam(param: string, idOf: (value: string) => string, ready: boolean) {
  const [params, setParams] = useSearchParams();
  const value = params.get(param);
  const done = useRef<string | null>(null);
  useEffect(() => {
    if (!value || !ready || done.current === value) return;
    done.current = value;
    const element = document.getElementById(idOf(value));
    if (element) jumpTo(element);
    setParams((p) => { p.delete(param); return p; }, { replace: true });
  }, [value, ready, param, idOf, setParams]);
}

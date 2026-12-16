import { useEffect, useRef } from "react";

/**
 * PT-33 (#1614 PP-2, also #1074 IV17-1 and #1089 TZ-3): Back closes the top layer (a dialog or sheet) before it
 * navigates. One implementation, used by the shared Dialog (so BottomSheet and ConfirmDialog too):
 * - opening pushes one history entry on the same address (state only, the router's own state kept);
 * - closing any other way (Close, Esc, Cancel, outside click, a finished action) takes that entry away with
 *   history.back(), so there's never a second, empty Back;
 * - nested layers have an entry each, and Back closes the top one only;
 * - a layer whose close is refused (unsaved input asking "Discard changes?") gets its entry back while it asks;
 * - a layer that ended by navigating leaves its entry behind; Back skips it, so it returns to the page before the
 *   layer, never to a half-closed one;
 * - layers are never in the address; Undo toasts aren't layers. Browser Back, Android Back and the iOS edge swipe all
 *   come as popstate: nothing listens to keys.
 */
type Layer = { id: number; close: () => void; isOpen: () => boolean };

const KEY = "clubroomLayers";
const stack: Layer[] = [];
const finished = new Set<number>();                 // layers that ended without popping their entry (they navigated)
const navigating = new Set<number>();               // #1867: open when the app started a navigation, so they end by it
let nextId = 1;
let listening = false;

const entryLayers = (): number[] => {
  const state = window.history.state as Record<string, unknown> | null;
  return Array.isArray(state?.[KEY]) ? (state![KEY] as number[]) : [];
};

function push(id: number) {
  window.history.pushState({ ...(window.history.state ?? {}), [KEY]: [...entryLayers(), id] }, "");
}

function onPopState() {
  const here = entryLayers();
  const top = stack[stack.length - 1];
  if (top && !here.includes(top.id)) {
    // Back took the top layer's entry: close it. If it stays open (it asks before losing input), its entry comes back.
    stack.pop();
    top.close();
    setTimeout(() => {
      if (top.isOpen() && !stack.includes(top)) { stack.push(top); push(top.id); }
    }, 0);
    return;
  }
  // an entry left by a layer that finished by navigating: nothing to close here, so go on to the page before it
  const last = here[here.length - 1];
  if (last !== undefined && finished.has(last) && !stack.some((layer) => layer.id === last)) window.history.back();
}

function listen() {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("popstate", onPopState);
}

/** Gives an open layer its Back entry. `onClose` is how the layer closes (the dialog's onOpenChange(false)). */
export function useBackLayer(open: boolean, onClose: () => void) {
  const close = useRef(onClose);
  close.current = onClose;
  const isOpen = useRef(open);
  isOpen.current = open;
  useEffect(() => {
    if (!open || typeof window === "undefined") return;
    listen();
    const id = nextId++;
    const opened = window.location.pathname + window.location.search;
    const layer: Layer = { id, close: () => close.current(), isOpen: () => isOpen.current };
    stack.push(layer);
    push(id);
    return () => {
      const at = stack.indexOf(layer);
      if (at === -1) return;                                       // Back already took it
      stack.splice(at, 1);
      // #1867: the app is navigating away (a confirm's Go to…, a link in the dialog). The router moves only once the
      // page's code has loaded, so the address may not have changed yet; history.back() now would undo that navigation
      if (navigating.delete(id)) { finished.add(id); return; }
      const here = entryLayers();
      if (here[here.length - 1] === id && window.location.pathname + window.location.search === opened) window.history.back();
      else finished.add(id);                                       // it navigated, or a newer entry sits on top
    };
  }, [open]);
}

/**
 * #1867: the app starts a navigation (the shared navigate and Link call this): every open layer ends by it, so when it
 * closes it leaves its entry (Back skips it, as for any layer that navigated) instead of taking it with history.back().
 */
export function layersLeaveByNavigation() {
  for (const layer of stack) navigating.add(layer.id);
}

/** For tests. */
export function resetBackLayers() {
  stack.length = 0;
  finished.clear();
  navigating.clear();
}

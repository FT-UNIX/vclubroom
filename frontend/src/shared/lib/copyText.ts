import { toast } from "sonner";

/** "⌘C" on Apple keyboards, "Ctrl+C" elsewhere. */
function copyKeys() {
  const platform = typeof navigator === "undefined" ? "" : navigator.platform || navigator.userAgent;
  return /Mac|iPhone|iPad|iPod/.test(platform) ? "⌘C" : "Ctrl+C";
}

/** Touch screens (iPhone, iPad) copy by touch, not keys (F1366-1). */
function touch() {
  try { return typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches; } catch { return false; }
}

/** Selects the element's text, an input's or textarea's value, or its contents, so the person can copy it by hand. */
function selectText(id: string | undefined): boolean {
  const element = id ? document.getElementById(id) : null;
  if (!element) return false;
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    element.focus();
    element.select();
    return true;
  }
  const range = document.createRange();
  range.selectNodeContents(element);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  return true;
}

/**
 * CP-1, CP-2 (#1366): every Copy button. Success says what was copied ("Token copied."). Without a clipboard (an
 * insecure page, an old browser) or when the browser refuses, the text is selected (`select`: the id of the element
 * that shows it) and the toast says "Press Ctrl+C to copy." (⌘C on Apple keyboards; on touch screens, "Touch and hold
 * the selected text, then choose Copy."), so a secret shown once is never lost. With nothing on screen to select, it
 * says "Couldn't copy the {what}."
 */
export async function copyText(value: string, what: string, { select }: { select?: string } = {}): Promise<boolean> {
  try {
    if (!navigator.clipboard?.writeText) throw new Error("no clipboard");
    await navigator.clipboard.writeText(value);
    toast.success(`${what} copied.`);
    return true;
  } catch {
    // F1366-2: a hint only when the text is selected and on screen; otherwise just that it didn't copy
    if (!selectText(select)) toast(`Couldn't copy the ${what.toLowerCase()}.`);
    else toast(touch() ? "Touch and hold the selected text, then choose Copy." : `Press ${copyKeys()} to copy.`);
    return false;
  }
}

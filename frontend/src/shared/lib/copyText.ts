import { toast } from "sonner";

/** "⌘C" on Apple keyboards, "Ctrl+C" elsewhere. */
function copyKeys() {
  const platform = typeof navigator === "undefined" ? "" : navigator.platform || navigator.userAgent;
  return /Mac|iPhone|iPad|iPod/.test(platform) ? "⌘C" : "Ctrl+C";
}

/** Selects the element's text, an input's or textarea's value, or its contents, so the person can copy it by hand. */
function selectText(id: string | undefined) {
  const element = id ? document.getElementById(id) : null;
  if (!element) return;
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    element.focus();
    element.select();
    return;
  }
  const range = document.createRange();
  range.selectNodeContents(element);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

/**
 * CP-1, CP-2 (#1366): every Copy button. Success says what was copied ("Token copied."). Without a clipboard (an
 * insecure page, an old browser) or when the browser refuses, the text is selected (`select`: the id of the element
 * that shows it) and the toast says "Press Ctrl+C to copy." (⌘C on Apple), so a secret shown once is never lost.
 */
export async function copyText(value: string, what: string, { select }: { select?: string } = {}): Promise<boolean> {
  try {
    if (!navigator.clipboard?.writeText) throw new Error("no clipboard");
    await navigator.clipboard.writeText(value);
    toast.success(`${what} copied.`);
    return true;
  } catch {
    selectText(select);
    toast(`Press ${copyKeys()} to copy.`);
    return false;
  }
}

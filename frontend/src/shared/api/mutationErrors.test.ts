import { describe, expect, it } from "vitest";

// Every component's and hook's source (E57-S01): the API client throws on every error response (client.ts), so a
// failure is only silent when the call site drops it.
const sources = import.meta.glob(["/src/**/*.ts", "/src/**/*.tsx", "!/src/**/*.test.ts", "!/src/**/*.test.tsx"],
  { query: "?raw", import: "default", eager: true }) as Record<string, string>;

/** Each .mutate( or .mutateAsync( call: the variable, the call text up to its closing parenthesis, and its offset. */
function calls(source: string) {
  const found: { name: string; text: string; at: number }[] = [];
  const start = /(\w+)\.(mutate|mutateAsync)\(/g;
  for (let m = start.exec(source); m; m = start.exec(source)) {
    let depth = 1;
    let i = m.index + m[0].length;
    for (; i < source.length && depth; i++) {
      if (source[i] === "(") depth++;
      else if (source[i] === ")") depth--;
    }
    found.push({ name: m[1]!, text: source.slice(m.index, i), at: m.index });
  }
  return found;
}

/**
 * Hooks made with useAppMutation (#1060), which toast their own errors in words unless they say toastOnError: false:
 * a call on one of them is handled.
 */
const toastingHooks = new Set(Object.values(sources).flatMap((source) =>
  source.split(/\n(?=export )/).flatMap((block) => {
    const name = /^export function (use\w+)/.exec(block)?.[1];
    return name && block.includes("useAppMutation(") && !block.includes("toastOnError: false") ? [name] : [];
  })));

/**
 * Handled when the call or the file's own useMutation has onError; when its hook is a useAppMutation that toasts; when the error is caught (try, .catch, or a
 * ConfirmDialog's onConfirm or a confirm's run, which catch and toast); when the component shows the mutation's error
 * itself (x.isError, x.error);
 * or when a comment within two lines above or on the line says `errors:` and why it may stay quiet.
 */
function handled(source: string, call: { name: string; text: string; at: number }): boolean {
  if (call.text.includes("onError")) return true;
  const before = source.slice(Math.max(0, call.at - 300), call.at);
  const lineEnd = source.indexOf("\n", call.at);
  const after = source.slice(call.at + call.text.length, call.at + call.text.length + 80);
  const lines = source.slice(0, lineEnd === -1 ? undefined : lineEnd).split("\n").slice(-3).join("\n");
  if (/\/\/ errors:|\/\* errors:/.test(lines)) return true;
  if (/^\s*\.(catch|then\([^)]*\)\s*\.catch)\(/.test(after) || /\.catch\(/.test(after)) return true;
  if (/onConfirm=\{[^}]*$|(run|commit): \(?[^)]*\)? ?=> ?$/.test(before.replace(/\n/g, " "))) return true;
  const wider = source.slice(Math.max(0, call.at - 600), call.at);
  if (/try \{/.test(wider) && /\} catch\b/.test(source.slice(call.at, call.at + 600))) return true;
  if ([...toastingHooks].some((hook) => new RegExp(`const ${call.name} = ${hook}\\(`).test(source))) return true;
  // the mutation is made in this file with its own onError
  if (new RegExp(`const ${call.name} = useMutation\\(\\{[\\s\\S]{0,1500}?onError`).test(source)) return true;
  return new RegExp(`\\b${call.name}\\.(isError|error)\\b`).test(source);
}

describe("mutation call sites (E57-S01)", () => {
  it("every one shows its errors, or says why it may stay quiet", () => {
    const silent = Object.entries(sources).flatMap(([file, source]) => calls(source)
      .filter((call) => !handled(source, call))
      .map((call) => `${file}: ${call.text.replace(/\s+/g, " ").slice(0, 100)}`));
    expect(silent).toEqual([]);
  });

  it("knows the hooks that toast for themselves (#1060)", () => {
    expect([...toastingHooks]).toEqual(expect.arrayContaining(["useJoinClub", "useDecideJoinRequest"]));
  });

  it("finds the calls it guards", () => {
    expect(Object.values(sources).flatMap(calls).length).toBeGreaterThan(150);
  });
});

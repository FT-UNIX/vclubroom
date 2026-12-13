#!/usr/bin/env node
// E43-S09 (#707): frontend/ and web/ type-check with TypeScript 7, while typescript-eslint parses with TypeScript 6 (it
// declares typescript <6.1; see "//typescript" in the root package.json). This fails when the two drift apart:
//   1. the versions: each workspace's tsc is 7.x, and the linter's is 6.x;
//   2. every .ts/.tsx/.mts/.cts file parses with TypeScript 6 (syntax only 7 knows would break lint);
//   3. every tsconfig parses with TypeScript 6, with no option it doesn't know.
// Remove it with the pin, once typescript-eslint supports TypeScript 7.
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const workspaces = ["frontend", "web"];
const skip = new Set(["node_modules", "dist", ".next", "coverage", "test-results", "playwright-report", "out"]);
const problems = [];

const versionOf = (from, name) => createRequire(join(from, "package.json"))(`${name}/package.json`).version;

/**
 * The typescript-estree a workspace's linter parses with, found the way Node finds it (#932): the workspace's
 * typescript-eslint, that package's parser, that parser's typescript-estree. Each step from the one before, so it holds
 * however npm lays them out: hoisted to the root, or nested under a workspace or a package when versions differ.
 */
function linterEstreeOf(workspace) {
  const step = (from, name) => createRequire(from).resolve(name);
  const tsEslint = step(join(root, workspace, "package.json"), "typescript-eslint/package.json");
  const parser = step(tsEslint, "@typescript-eslint/parser/package.json");
  return step(parser, "@typescript-eslint/typescript-estree");
}

/** Each workspace's linter TypeScript, the very copy its typescript-estree loads. */
const linters = Object.fromEntries(workspaces.map((w) => {
  const estree = linterEstreeOf(w);
  const ts = createRequire(estree)("typescript");
  // Where it isn't 6.x the pin has come undone (npm nested typescript-eslint, and its parser found the workspace's 7):
  // say so, and don't parse with an API this script isn't written for
  if (!ts.version.startsWith("6.")) {
    const at = relative(root, createRequire(estree).resolve("typescript/package.json"));
    problems.push(`${w}/: typescript-eslint parses with TypeScript ${ts.version} (${at}), expected 6.x: the root pin no longer reaches it`);
  }
  const tsc = versionOf(join(root, w), "typescript");
  if (!tsc.startsWith("7.")) problems.push(`${w}/ type-checks with TypeScript ${tsc}, expected 7.x`);
  return [w, ts];
}));

function* sources(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (skip.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* sources(full);
    else if (/\.(c|m)?tsx?$/.test(entry.name)) yield full;
  }
}

let files = 0;
for (const w of workspaces) {
  const ts = linters[w];
  if (!ts.version.startsWith("6.")) continue;            // reported above
  for (const file of sources(join(root, w))) {
    files++;
    const kind = file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, false, kind);
    for (const d of source.parseDiagnostics) {
      const { line } = source.getLineAndCharacterOfPosition(d.start ?? 0);
      problems.push(`${relative(root, file)}:${line + 1}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`);
    }
  }
  for (const name of readdirSync(join(root, w)).filter((n) => /^tsconfig.*\.json$/.test(n))) {
    const path = join(root, w, name);
    const read = ts.readConfigFile(path, ts.sys.readFile);
    const parsed = read.error ? { errors: [read.error] } : ts.parseJsonConfigFileContent(read.config, ts.sys, dirname(path), undefined, path);
    // "No inputs were found" (18003) is about files, not options; solution-style tsconfigs have none of their own
    for (const e of parsed.errors.filter((e) => e.code !== 18003)) problems.push(`${relative(root, path)}: ${ts.flattenDiagnosticMessageText(e.messageText, " ")}`);
  }
}

const linterVersions = workspaces.map((w) => `${w}/ ${linters[w].version}`).join(", ");
if (problems.length) {
  console.error(`The linter (TypeScript ${linterVersions}) and tsc 7 have drifted apart:\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log(`✓ ${files} files and the tsconfigs parse with the linter's TypeScript (${linterVersions}); tsc is 7.x in ${workspaces.join(" and ")}.`);

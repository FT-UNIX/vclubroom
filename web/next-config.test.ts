import { getDefineEnv } from "next/dist/build/define-env";
import { defaultConfig, type NextConfigComplete } from "next/dist/server/config-shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseVersion } from "@/shared/lib/appUpdate";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

/** What the browser bundle's __CLUBROOM_VERSION__ becomes: this app's config through Next's own define step. */
async function builtVersion(appVersion: string | undefined): Promise<unknown> {
  if (appVersion !== undefined) vi.stubEnv("APP_VERSION", appVersion);
  const { default: config } = await import("./next.config");
  const complete = { ...defaultConfig, ...config, experimental: { ...defaultConfig.experimental, ...config.experimental } } as unknown as NextConfigComplete;
  const define = getDefineEnv({
    isTurbopack: true, config: complete, dev: false, distDir: ".next", projectPath: import.meta.dirname,
    clientRouterFilters: undefined, fetchCacheKeyPrefix: undefined, hasRewrites: false, isClient: true,
    isEdgeServer: false, isNodeServer: false, middlewareMatchers: undefined, omitNonDeterministic: true, rewrites: undefined,
  } as unknown as Parameters<typeof getDefineEnv>[0]);
  return new Function(`return (${define.__CLUBROOM_VERSION__})`)();
}

describe("the build's version constant (UP-1, #1752)", () => {
  it("is the release itself, as X-Clubroom-Version sends it", async () => {
    const version = await builtVersion("1.5.0");
    expect(version).toBe("1.5.0");
    expect(parseVersion(version as string)).toEqual([1, 5, 0]);
  });

  it("is empty for a build without a release, so the bar never shows", async () => {
    vi.stubEnv("APP_VERSION", undefined as unknown as string);
    expect(await builtVersion(undefined)).toBe("");
  });
});

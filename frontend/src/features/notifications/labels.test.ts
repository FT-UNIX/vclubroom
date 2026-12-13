import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { LABELS } from "./labels";

const root = resolve(__dirname, "../../../..");

/** The types the API's schema names for a preference. */
function schemaTypes(): string[] {
  const schema = readFileSync(resolve(root, "frontend/src/shared/api/schema.d.ts"), "utf8");
  const view = schema.slice(schema.indexOf("        PreferenceView: {"));
  return [...view.slice(0, view.indexOf("};")).matchAll(/"([A-Z_]+)"/g)].map((m) => m[1]!).filter((t) => !/^(CLUBS|EVENTS|MESSAGES|GOALS|PEOPLE|BADGES|MODERATION|ACCOUNT|ADMIN)$/.test(t));
}

/** The types the Rust backend sends (notify/src/types.rs), CamelCase to SNAKE_CASE. */
function backendTypes(): string[] {
  const source = readFileSync(resolve(root, "backend-rs/crates/areas/notify/src/types.rs"), "utf8");
  // F372-4: the whole invocation, up to its closing line, not the first "}" (an entry may hold one)
  const list = /^types! \{\n([\s\S]*?)^\}/m.exec(source)?.[1] ?? "";
  expect(list).not.toBe("");
  return [...list.matchAll(/^\s+([A-Z][A-Za-z0-9]+) = /gm)].map((m) => m[1]!.replace(/(?<!^)(?=[A-Z])/g, "_").toUpperCase());
}

describe("notification labels (#1149, NT-6)", () => {
  it("gives every type its own words, never its code", () => {
    const types = [...new Set([...schemaTypes(), ...backendTypes()])];
    expect(types.length).toBeGreaterThan(40);
    expect(types.filter((type) => !LABELS[type]?.label)).toEqual([]);
  });

  it("uses the I-and-my voice for the 42 login and the Clubroom name (WQ-12)", () => {
    expect(LABELS.FT_LOGIN_HIDDEN_BY_ADMIN?.label).toBe("An admin hides my 42 login");
    expect(LABELS.FT_LOGIN_SHOWN_AGAIN?.label).toBe("My 42 login shows again");
    expect(LABELS.CLUBROOM_NAME_ASSIGNED?.label).toBe("I get a Clubroom name");
  });

  it("uses the design lead's words for event hosts and co-owner invitations (N-1, F372-3)", () => {
    expect(LABELS.EVENT_HOST_CHANGED?.label).toBe("I'm made the host of an event");
    expect(LABELS.OWNERSHIP_INVITATION_EXPIRED?.label).toBe("An invitation to co-own a club ends");
  });
});

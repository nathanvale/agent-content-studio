import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseStrictJson } from "../catalogue/strict-text.ts";
import { resolveKeepAccount, resolveKeepSetting } from "../settings/rules.ts";

type UserLayer =
  | { readonly kind: "read"; readonly value: unknown }
  | { readonly kind: "unreadable"; readonly cause: string }
  | { readonly kind: "unopened"; readonly cause: string };

function readUserLayer(where: string): UserLayer {
  let bytes: Uint8Array;
  try {
    bytes = readFileSync(where);
  } catch (error) {
    const code: unknown = Reflect.get(Object(error), "code");
    if (code === "ENOENT") return { kind: "read", value: undefined };
    return {
      kind: "unopened",
      cause: typeof code === "string" ? code : String(error),
    };
  }
  const parsed = parseStrictJson(bytes);
  return parsed.kind === "ok"
    ? { kind: "read", value: parsed.value }
    : { kind: "unreadable", cause: parsed.cause.message };
}

export function keepSettingsFromState(stateRoot: string) {
  const where = join(stateRoot, "settings.json");
  const userLayer = readUserLayer(where);
  if (userLayer.kind === "unopened") {
    const unopened = {
      ok: false,
      cause: `The user Layer at ${where} cannot be read (${userLayer.cause})`,
      repair: `Give your user read permission on ${where} (or move it aside), then run this command again.`,
    } as const;
    return [unopened, unopened] as const;
  }
  if (userLayer.kind === "unreadable") {
    const unreadable = {
      ok: false,
      cause: `The user Layer at ${where} is not UTF-8 JSON (${userLayer.cause})`,
      repair: `Rewrite ${where} as a JSON object such as { "keep-folder": "<the ID of a Drive folder you own>" }, then run this command again.`,
    } as const;
    return [unreadable, unreadable] as const;
  }
  return [
    resolveKeepSetting(userLayer.value, where),
    resolveKeepAccount(userLayer.value, where),
  ] as const;
}
